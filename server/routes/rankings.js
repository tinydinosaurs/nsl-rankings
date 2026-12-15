const express = require('express');
const { authenticate, requireAdmin } = require('../middleware/auth');
const {
	computeRankings,
	getCompetitorHistory,
	computeCompetitorScores,
	isResultCounted,
} = require('../db/rankings');
const { isValidDivision } = require('../constants/divisions');
const {
	assertDivisionsKnownIfAmateursExcluded,
} = require('../utils/divisionChecks');
const {
	NotFoundError,
	ValidationError,
	ConflictError,
	asyncHandler,
} = require('../middleware/errors');

const { generatePlaceholderEmail } = require('../utils/competitorUtils');

function createRankingsRouter(db) {
	const router = express.Router();

	// Upper bound on ids per bulk-delete request. Far above the league's real
	// size (~50 competitors), but keeps a malformed request from building a
	// giant IN (...) list.
	const BULK_DELETE_MAX = 500;

	// Validates `req.body.ids` for the bulk-delete endpoints and returns a
	// de-duplicated array of positive integers.
	function parseBulkIds(body) {
		const ids = body?.ids;
		if (!Array.isArray(ids) || ids.length === 0) {
			throw new ValidationError('ids must be a non-empty array');
		}
		if (ids.length > BULK_DELETE_MAX) {
			throw new ValidationError(
				`Cannot delete more than ${BULK_DELETE_MAX} records at once`,
			);
		}
		if (!ids.every((id) => Number.isInteger(id) && id > 0)) {
			throw new ValidationError('ids must contain only positive integers');
		}
		return [...new Set(ids)];
	}

	// Deletes rows by id from `table`, plus their tournament_results rows via
	// `resultsFk`, in one transaction. Results are removed explicitly rather
	// than relying on ON DELETE CASCADE so the outcome does not depend on the
	// connection's foreign_keys pragma. Ids that no longer exist are skipped,
	// so a stale selection in a second browser tab doesn't fail the batch.
	function bulkDelete(table, resultsFk, ids) {
		const placeholders = ids.map(() => '?').join(', ');
		return db.transaction(() => {
			db.prepare(
				`DELETE FROM tournament_results WHERE ${resultsFk} IN (${placeholders})`,
			).run(...ids);
			return db
				.prepare(`DELETE FROM ${table} WHERE id IN (${placeholders})`)
				.run(...ids).changes;
		})();
	}

	// Validates an optional `division` from a request body.
	// Returns undefined when absent (leave unchanged), else 'pro' | 'amateur' | null.
	function parseDivisionInput(value) {
		if (value === undefined) return undefined;
		const normalized = value === '' ? null : value;
		if (!isValidDivision(normalized)) {
			throw new ValidationError(
				'division must be "pro", "amateur", "youth", or null',
			);
		}
		return normalized;
	}

	// GET /api/rankings — authenticated rankings table
	router.get('/', authenticate, (req, res) => {
		const rankings = computeRankings(db);
		res.json(rankings);
	});

	// GET /api/rankings/public — public rankings table (no auth required)
	// Fresh for 1 minute, then served stale for up to 4 more while the browser
	// refetches in the background. Embeds on external sites (e.g. the WordPress
	// leaderboard page) still absorb traffic spikes, and edits show up within a
	// minute instead of five. Admin pages should use GET /api/rankings instead,
	// which is never cached.
	router.get('/public', (req, res) => {
		const rankings = computeRankings(db);
		const { tournament_count, last_updated } = db
			.prepare(
				`SELECT COUNT(*) as tournament_count, MAX(date) as last_updated FROM tournaments`,
			)
			.get();
		res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=240');
		res.json({ rankings, tournament_count, last_updated });
	});

	// GET /api/rankings/competitors — enhanced list with scores, counts, and filtering
	router.get(
		'/competitors',
		authenticate,
		asyncHandler((req, res) => {
			const { filter } = req.query; // 'placeholder-emails' | 'members' | 'non-members'

			// Get all competitors with email status
			const competitors = db
				.prepare(
					`
    SELECT 
      id, 
      name, 
      email,
      is_member,
      created_at,
      CASE 
        WHEN email IS NULL OR email LIKE '%.nsl@placeholder.local' THEN 1
        ELSE 0
      END as has_placeholder_email
    FROM competitors 
    ORDER BY name
  `,
				)
				.all();

			// Enhance with scores and tournament counts
			const enhancedCompetitors = competitors.map((competitor) => {
				// Get total score using existing function
				const scores = computeCompetitorScores(competitor.id, db);

				// Count tournaments attended
				const tournamentCount =
					db
						.prepare(
							`
      SELECT COUNT(DISTINCT tournament_id) as count
      FROM tournament_results 
      WHERE competitor_id = ?
    `,
						)
						.get(competitor.id)?.count || 0;

				return {
					id: competitor.id,
					name: competitor.name,
					email: competitor.email,
					is_member: competitor.is_member === 1,
					has_placeholder_email: Boolean(competitor.has_placeholder_email),
					total_score: scores.total,
					tournament_count: tournamentCount,
					created_at: competitor.created_at,
				};
			});

			// Apply filtering if requested
			let filteredCompetitors = enhancedCompetitors;
			if (filter === 'placeholder-emails') {
				filteredCompetitors = enhancedCompetitors.filter(
					(c) => c.has_placeholder_email,
				);
			} else if (filter === 'members') {
				filteredCompetitors = enhancedCompetitors.filter((c) => c.is_member);
			} else if (filter === 'non-members') {
				filteredCompetitors = enhancedCompetitors.filter((c) => !c.is_member);
			}

			res.json(filteredCompetitors);
		}),
	);

	// GET /api/rankings/competitors/:id — competitor detail with history
	router.get(
		'/competitors/:id',
		authenticate,
		requireAdmin,
		asyncHandler((req, res) => {
			const competitor = db
				.prepare('SELECT * FROM competitors WHERE id = ?')
				.get(req.params.id);
			if (!competitor) throw new NotFoundError('Competitor');
			res.json(competitor);
		}),
	);

	router.get(
		'/competitors/:id/history',
		authenticate,
		requireAdmin,
		asyncHandler((req, res) => {
			const competitor = db
				.prepare('SELECT * FROM competitors WHERE id = ?')
				.get(req.params.id);
			if (!competitor) throw new NotFoundError('Competitor');

			const rawResults = db
				.prepare(
					`SELECT
                        tr.id as result_id,
                        t.id as tournament_id,
                        t.name as tournament_name,
                        t.date as tournament_date,
                        t.has_knockdowns,
                        t.has_distance,
                        t.has_speed,
                        t.has_woods,
                        tr.knockdowns_earned,
                        tr.distance_earned,
                        tr.speed_earned,
                        tr.woods_earned,
                        tr.division,
                        t.amateurs_ranked,
                        (SELECT COUNT(*) + 1
                         FROM tournament_results tr2
                         WHERE tr2.tournament_id = tr.tournament_id
                           AND tr2.competitor_id != tr.competitor_id
                           AND (
                             COALESCE(CASE WHEN t.has_knockdowns THEN tr2.knockdowns_earned ELSE 0 END, 0) +
                             COALESCE(CASE WHEN t.has_distance   THEN tr2.distance_earned   ELSE 0 END, 0) +
                             COALESCE(CASE WHEN t.has_speed      THEN tr2.speed_earned      ELSE 0 END, 0) +
                             COALESCE(CASE WHEN t.has_woods      THEN tr2.woods_earned      ELSE 0 END, 0)
                           ) > (
                             COALESCE(CASE WHEN t.has_knockdowns THEN tr.knockdowns_earned ELSE 0 END, 0) +
                             COALESCE(CASE WHEN t.has_distance   THEN tr.distance_earned   ELSE 0 END, 0) +
                             COALESCE(CASE WHEN t.has_speed      THEN tr.speed_earned      ELSE 0 END, 0) +
                             COALESCE(CASE WHEN t.has_woods      THEN tr.woods_earned      ELSE 0 END, 0)
                           )
                        ) AS tournament_rank
                    FROM tournament_results tr
                    JOIN tournaments t ON t.id = tr.tournament_id
                    WHERE tr.competitor_id = ?
                    ORDER BY t.date DESC`,
				)
				.all(req.params.id);

			// Suppress earned values for events disabled on that tournament,
			// so disabled events render as null (shown as '—') on the frontend.
			// tournament_rank passes through via ...r spread.
			// `counted` is false for amateur results from tournaments that don't
			// rank amateurs; the competitor page flags those rows.
			const results = rawResults.map(
				({
					has_knockdowns,
					has_distance,
					has_speed,
					has_woods,
					amateurs_ranked,
					...r
				}) => ({
					...r,
					counted: isResultCounted(r.division, amateurs_ranked),
					knockdowns_earned: has_knockdowns ? r.knockdowns_earned : null,
					distance_earned: has_distance ? r.distance_earned : null,
					speed_earned: has_speed ? r.speed_earned : null,
					woods_earned: has_woods ? r.woods_earned : null,
				}),
			);

			const scores = computeCompetitorScores(req.params.id, db);

			const allRankings = computeRankings(db);
			const competitorRanking = allRankings.find(
				(r) => r.id === Number(req.params.id),
			);
			const overallRank = competitorRanking ? competitorRanking.rank : null;

			res.json({ competitor, results, scores, overallRank });
		}),
	);

	// POST /api/rankings/competitors — admin adds a competitor
	router.post(
		'/competitors',
		authenticate,
		requireAdmin,
		asyncHandler((req, res) => {
			const { name, email } = req.body;
			if (!name?.trim()) {
				throw new ValidationError('Name is required');
			}

			// Optional is_member; default to false (matches production schema default).
			// Admins can flip the badge later via PUT.
			const isMemberFlag =
				typeof req.body.is_member === 'boolean'
					? req.body.is_member
						? 1
						: 0
					: 0;

			const trimmedName = name.trim();
			const trimmedEmail =
				email?.trim() || generatePlaceholderEmail(name.trim());

			// Check for duplicate email (if provided)
			if (trimmedEmail) {
				const existingEmail = db
					.prepare('SELECT id FROM competitors WHERE LOWER(email) = LOWER(?)')
					.get(trimmedEmail);
				if (existingEmail) {
					throw new ConflictError('Competitor with this email already exists', {
						id: existingEmail.id,
					});
				}
			}

			// Check for duplicate name (case-insensitive)
			const existingName = db
				.prepare('SELECT id FROM competitors WHERE LOWER(name) = LOWER(?)')
				.get(trimmedName);
			if (existingName) {
				throw new ConflictError('Competitor with this name already exists', {
					id: existingName.id,
				});
			}

			const result = db
				.prepare(
					'INSERT INTO competitors (name, email, is_member) VALUES (?, ?, ?)',
				)
				.run(trimmedName, trimmedEmail, isMemberFlag);
			res.status(201).json({
				id: result.lastInsertRowid,
				name: trimmedName,
				email: trimmedEmail,
				is_member: isMemberFlag === 1,
			});
		}),
	);

	// PUT /api/rankings/competitors/:id — admin edits competitor (partial update)
	router.put(
		'/competitors/:id',
		authenticate,
		requireAdmin,
		asyncHandler((req, res) => {
			const competitor = db
				.prepare(
					'SELECT id, name, email, is_member FROM competitors WHERE id = ?',
				)
				.get(req.params.id);
			if (!competitor) {
				throw new NotFoundError('Competitor');
			}

			// Partial update — fall back to existing value for any field not sent
			const trimmedName = req.body.name?.trim() || competitor.name;
			const trimmedEmail =
				'email' in req.body ? req.body.email?.trim() || null : competitor.email;
			const isMemberFlag =
				typeof req.body.is_member === 'boolean'
					? req.body.is_member
						? 1
						: 0
					: competitor.is_member;

			// Check for duplicate email (if changing)
			if (
				trimmedEmail &&
				trimmedEmail.toLowerCase() !== competitor.email?.toLowerCase()
			) {
				const existingEmail = db
					.prepare(
						'SELECT id FROM competitors WHERE LOWER(email) = LOWER(?) AND id != ?',
					)
					.get(trimmedEmail, req.params.id);
				if (existingEmail) {
					throw new ConflictError(
						'Another competitor with this email already exists',
						{ id: existingEmail.id },
					);
				}
			}

			// Check for duplicate name (if changing)
			if (trimmedName.toLowerCase() !== competitor.name.toLowerCase()) {
				const existingName = db
					.prepare(
						'SELECT id FROM competitors WHERE LOWER(name) = LOWER(?) AND id != ?',
					)
					.get(trimmedName, req.params.id);
				if (existingName) {
					throw new ConflictError(
						'Another competitor with this name already exists',
						{ id: existingName.id },
					);
				}
			}

			db.prepare(
				'UPDATE competitors SET name = ?, email = ?, is_member = ? WHERE id = ?',
			).run(trimmedName, trimmedEmail, isMemberFlag, req.params.id);
			res.json({
				id: parseInt(req.params.id),
				name: trimmedName,
				email: trimmedEmail,
				is_member: isMemberFlag === 1,
			});
		}),
	);

	// DELETE /api/rankings/competitors/:id — admin deletes competitor and all results
	router.delete(
		'/competitors/:id',
		authenticate,
		requireAdmin,
		asyncHandler((req, res) => {
			const competitor = db
				.prepare('SELECT id FROM competitors WHERE id = ?')
				.get(req.params.id);
			if (!competitor) {
				throw new NotFoundError('Competitor');
			}

			db.prepare('DELETE FROM competitors WHERE id = ?').run(req.params.id);
			res.json({ success: true });
		}),
	);

	// POST /api/rankings/competitors/bulk-delete — admin deletes several
	// competitors (and all their results) in one transaction. Body: { ids }.
	router.post(
		'/competitors/bulk-delete',
		authenticate,
		requireAdmin,
		asyncHandler((req, res) => {
			const ids = parseBulkIds(req.body);
			const deleted = bulkDelete('competitors', 'competitor_id', ids);
			res.json({ success: true, deleted });
		}),
	);

	// GET /api/rankings/tournaments — enhanced list with participant counts and event info
	router.get(
		'/tournaments',
		authenticate,
		asyncHandler((req, res) => {
			const tournaments = db
				.prepare('SELECT * FROM tournaments ORDER BY date DESC')
				.all();

			// Enhance with participant counts and active events summary
			const enhancedTournaments = tournaments.map((tournament) => {
				// Count participants
				const participantCount =
					db
						.prepare(
							'SELECT COUNT(*) as count FROM tournament_results WHERE tournament_id = ?',
						)
						.get(tournament.id)?.count || 0;

				// Create active events array
				const activeEvents = [];
				if (tournament.has_knockdowns) activeEvents.push('knockdowns');
				if (tournament.has_distance) activeEvents.push('distance');
				if (tournament.has_speed) activeEvents.push('speed');
				if (tournament.has_woods) activeEvents.push('woods');

				return {
					...tournament,
					participant_count: participantCount,
					active_events: activeEvents,
					active_event_count: activeEvents.length,
				};
			});

			res.json(enhancedTournaments);
		}),
	);

	// GET /api/rankings/tournaments/:id — tournament detail with participant roster
	router.get(
		'/tournaments/:id',
		authenticate,
		asyncHandler((req, res) => {
			// Get tournament info
			const tournament = db
				.prepare('SELECT * FROM tournaments WHERE id = ?')
				.get(req.params.id);
			if (!tournament) {
				throw new NotFoundError('Tournament');
			}

			// Get all participants with their results for this tournament
			const participants = db
				.prepare(
					`
      SELECT 
        tr.id as result_id,
        tr.competitor_id,
        c.name as competitor_name,
        c.email as competitor_email,
        c.is_member as competitor_is_member,
        tr.knockdowns_earned,
        tr.distance_earned,
        tr.speed_earned,
        tr.woods_earned,
        tr.division
      FROM tournament_results tr
      JOIN competitors c ON c.id = tr.competitor_id
      WHERE tr.tournament_id = ?
      ORDER BY c.name
    `,
				)
				.all(req.params.id);

			// Calculate event scores for each participant
			const participantsWithScores = participants.map((p) => {
				const scores = {};

				// Calculate percentage scores for each active event
				if (tournament.has_knockdowns && p.knockdowns_earned !== null) {
					scores.knockdowns_score =
						(p.knockdowns_earned / tournament.total_points_knockdowns) * 100;
				}
				if (tournament.has_distance && p.distance_earned !== null) {
					scores.distance_score =
						(p.distance_earned / tournament.total_points_distance) * 100;
				}
				if (tournament.has_speed && p.speed_earned !== null) {
					scores.speed_score =
						(p.speed_earned / tournament.total_points_speed) * 100;
				}
				if (tournament.has_woods && p.woods_earned !== null) {
					scores.woods_score =
						(p.woods_earned / tournament.total_points_woods) * 100;
				}

				return {
					...p,
					counted: isResultCounted(p.division, tournament.amateurs_ranked),
					scores,
				};
			});

			res.json({
				tournament,
				participants: participantsWithScores,
				participant_count: participantsWithScores.length,
			});
		}),
	);

	// POST /api/rankings/tournaments — admin creates tournament manually
	router.post(
		'/tournaments',
		authenticate,
		requireAdmin,
		asyncHandler((req, res) => {
			const {
				name,
				date,
				has_knockdowns = 1,
				has_distance = 1,
				has_speed = 1,
				has_woods = 1,
				total_points_knockdowns = 120,
				total_points_distance = 120,
				total_points_speed = 120,
				total_points_woods = 120,
				amateurs_ranked = 1,
			} = req.body;

			if (!date) {
				throw new ValidationError('Date is required');
			}

			// Validate total_points_* — must be finite positive numbers
			for (const [field, val] of Object.entries({
				total_points_knockdowns,
				total_points_distance,
				total_points_speed,
				total_points_woods,
			})) {
				const num = parseFloat(val);
				if (!isFinite(num) || num <= 0) {
					throw new ValidationError(`${field} must be a positive number`);
				}
			}

			// Check for duplicate name+date
			const duplicate = db
				.prepare(
					'SELECT id FROM tournaments WHERE date = ? AND (name = ? OR (name IS NULL AND ? IS NULL))',
				)
				.get(date, name || null, name || null);
			if (duplicate) {
				throw new ConflictError(
					'A tournament with this name and date already exists',
					{ tournament_id: duplicate.id },
				);
			}

			const result = db
				.prepare(
					`
      INSERT INTO tournaments
        (name, date, has_knockdowns, has_distance, has_speed, has_woods,
         total_points_knockdowns, total_points_distance, total_points_speed, total_points_woods,
         amateurs_ranked)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
				)
				.run(
					name || null,
					date,
					has_knockdowns ? 1 : 0,
					has_distance ? 1 : 0,
					has_speed ? 1 : 0,
					has_woods ? 1 : 0,
					total_points_knockdowns,
					total_points_distance,
					total_points_speed,
					total_points_woods,
					amateurs_ranked ? 1 : 0,
				);

			res.status(201).json({ id: result.lastInsertRowid });
		}),
	);

	// DELETE /api/rankings/tournaments/:id — admin deletes tournament and all its results
	router.delete(
		'/tournaments/:id',
		authenticate,
		requireAdmin,
		asyncHandler((req, res) => {
			const t = db
				.prepare('SELECT id FROM tournaments WHERE id = ?')
				.get(req.params.id);
			if (!t) {
				throw new NotFoundError('Tournament');
			}
			db.prepare('DELETE FROM tournaments WHERE id = ?').run(req.params.id);
			res.json({ success: true });
		}),
	);

	// POST /api/rankings/tournaments/bulk-delete — admin deletes several
	// tournaments (and all their results) in one transaction. Body: { ids }.
	router.post(
		'/tournaments/bulk-delete',
		authenticate,
		requireAdmin,
		asyncHandler((req, res) => {
			const ids = parseBulkIds(req.body);
			const deleted = bulkDelete('tournaments', 'tournament_id', ids);
			res.json({ success: true, deleted });
		}),
	);

	// DELETE /api/rankings/tournaments/:id/results — admin removes all results for a
	// tournament but keeps the tournament record (name, date, event config) intact.
	router.delete(
		'/tournaments/:id/results',
		authenticate,
		requireAdmin,
		asyncHandler((req, res) => {
			const t = db
				.prepare('SELECT id FROM tournaments WHERE id = ?')
				.get(req.params.id);
			if (!t) {
				throw new NotFoundError('Tournament');
			}
			const result = db
				.prepare('DELETE FROM tournament_results WHERE tournament_id = ?')
				.run(req.params.id);
			res.json({ success: true, deleted: result.changes });
		}),
	);

	// PUT /api/rankings/tournaments/:id — admin edits tournament metadata
	router.put(
		'/tournaments/:id',
		authenticate,
		requireAdmin,
		asyncHandler((req, res) => {
			const tournament = db
				.prepare('SELECT * FROM tournaments WHERE id = ?')
				.get(req.params.id);
			if (!tournament) {
				throw new NotFoundError('Tournament');
			}

			const {
				name,
				date,
				has_knockdowns,
				has_distance,
				has_speed,
				has_woods,
				total_points_knockdowns,
				total_points_distance,
				total_points_speed,
				total_points_woods,
				amateurs_ranked,
			} = req.body;

			// Validate required fields
			if (date !== undefined && !date) {
				throw new ValidationError('Date cannot be null or empty');
			}

			// Validate total_points_* — must be finite positive numbers if provided
			for (const [field, val] of Object.entries({
				total_points_knockdowns,
				total_points_distance,
				total_points_speed,
				total_points_woods,
			})) {
				if (val !== undefined) {
					const num = parseFloat(val);
					if (!isFinite(num) || num <= 0) {
						throw new ValidationError(`${field} must be a positive number`);
					}
				}
			}

			// Always check for duplicates using current values as fallback for unchanged fields
			const checkName = name !== undefined ? name || null : tournament.name;
			const checkDate = date !== undefined ? date : tournament.date;
			const duplicate = db
				.prepare(
					'SELECT id FROM tournaments WHERE date = ? AND (name = ? OR (name IS NULL AND ? IS NULL)) AND id != ?',
				)
				.get(checkDate, checkName, checkName, req.params.id);
			if (duplicate) {
				throw new ConflictError(
					'Another tournament with this name and date already exists',
					{ tournament_id: duplicate.id },
				);
			}

			// Build update query dynamically based on provided fields
			const updates = [];
			const values = [];

			if (name !== undefined) {
				updates.push('name = ?');
				values.push(name || null);
			}
			if (date !== undefined) {
				updates.push('date = ?');
				values.push(date);
			}
			if (has_knockdowns !== undefined) {
				updates.push('has_knockdowns = ?');
				values.push(has_knockdowns ? 1 : 0);
			}
			if (has_distance !== undefined) {
				updates.push('has_distance = ?');
				values.push(has_distance ? 1 : 0);
			}
			if (has_speed !== undefined) {
				updates.push('has_speed = ?');
				values.push(has_speed ? 1 : 0);
			}
			if (has_woods !== undefined) {
				updates.push('has_woods = ?');
				values.push(has_woods ? 1 : 0);
			}
			if (total_points_knockdowns !== undefined) {
				updates.push('total_points_knockdowns = ?');
				values.push(total_points_knockdowns);
			}
			if (total_points_distance !== undefined) {
				updates.push('total_points_distance = ?');
				values.push(total_points_distance);
			}
			if (total_points_speed !== undefined) {
				updates.push('total_points_speed = ?');
				values.push(total_points_speed);
			}
			if (total_points_woods !== undefined) {
				updates.push('total_points_woods = ?');
				values.push(total_points_woods);
			}
			if (amateurs_ranked !== undefined) {
				updates.push('amateurs_ranked = ?');
				values.push(amateurs_ranked ? 1 : 0);
			}

			if (updates.length === 0) {
				throw new ValidationError('No valid fields provided for update');
			}

			// Perform the update. Turning off amateur ranking is rejected (and
			// rolled back) if any existing result has no division.
			values.push(req.params.id);
			const query = `UPDATE tournaments SET ${updates.join(', ')} WHERE id = ?`;
			db.transaction(() => {
				db.prepare(query).run(...values);
				assertDivisionsKnownIfAmateursExcluded(db, req.params.id);
			})();

			// Return updated tournament
			const updatedTournament = db
				.prepare('SELECT * FROM tournaments WHERE id = ?')
				.get(req.params.id);
			res.json(updatedTournament);
		}),
	);

	// POST /api/rankings/results — admin adds/updates a single result manually
	router.post(
		'/results',
		authenticate,
		requireAdmin,
		asyncHandler((req, res) => {
			const {
				competitor_id,
				tournament_id,
				knockdowns_earned,
				distance_earned,
				speed_earned,
				woods_earned,
			} = req.body;
			const division = parseDivisionInput(req.body.division);

			if (!competitor_id || !tournament_id) {
				throw new ValidationError(
					'competitor_id and tournament_id are required',
				);
			}

			const competitor = db
				.prepare('SELECT id FROM competitors WHERE id = ?')
				.get(competitor_id);
			if (!competitor) {
				throw new NotFoundError('Competitor');
			}

			const tournament = db
				.prepare('SELECT * FROM tournaments WHERE id = ?')
				.get(tournament_id);
			if (!tournament) {
				throw new NotFoundError('Tournament');
			}

			// Validate earned values — must be finite non-negative numbers or null
			for (const [field, val] of Object.entries({
				knockdowns_earned,
				distance_earned,
				speed_earned,
				woods_earned,
			})) {
				if (val !== undefined && val !== null) {
					const num = parseFloat(val);
					if (!isFinite(num) || num < 0) {
						throw new ValidationError(`${field} must be a non-negative number`);
					}
				}
			}

			const upsertResult = db.prepare(
				`
      INSERT INTO tournament_results
        (competitor_id, tournament_id, knockdowns_earned, distance_earned, speed_earned, woods_earned, division)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(competitor_id, tournament_id) DO UPDATE SET
        knockdowns_earned = excluded.knockdowns_earned,
        distance_earned = excluded.distance_earned,
        speed_earned = excluded.speed_earned,
        woods_earned = excluded.woods_earned,
        division = excluded.division
    `,
			);
			db.transaction(() => {
				upsertResult.run(
					competitor_id,
					tournament_id,
					knockdowns_earned ?? null,
					distance_earned ?? null,
					speed_earned ?? null,
					woods_earned ?? null,
					division ?? null,
				);
				assertDivisionsKnownIfAmateursExcluded(db, tournament_id);
			})();

			// Fetch and return the created/updated result
			const savedResult = db
				.prepare(
					'SELECT * FROM tournament_results WHERE competitor_id = ? AND tournament_id = ?',
				)
				.get(competitor_id, tournament_id);

			res.json({ success: true, result: savedResult });
		}),
	);

	// PUT /api/rankings/results/:id — admin edits an individual result
	router.put(
		'/results/:id',
		authenticate,
		requireAdmin,
		asyncHandler((req, res) => {
			const { knockdowns_earned, distance_earned, speed_earned, woods_earned } =
				req.body;
			const division = parseDivisionInput(req.body.division);

			// Get the existing result
			const result = db
				.prepare('SELECT * FROM tournament_results WHERE id = ?')
				.get(req.params.id);
			if (!result) {
				throw new NotFoundError('Tournament result');
			}

			// Validate that the tournament still exists
			const tournament = db
				.prepare('SELECT * FROM tournaments WHERE id = ?')
				.get(result.tournament_id);
			if (!tournament) {
				throw new NotFoundError('Tournament');
			}

			// Validate any provided earned values — must be finite non-negative numbers or null
			for (const [field, val] of Object.entries({
				knockdowns_earned,
				distance_earned,
				speed_earned,
				woods_earned,
			})) {
				if (val !== undefined && val !== null) {
					const num = parseFloat(val);
					if (!isFinite(num) || num < 0) {
						throw new ValidationError(`${field} must be a non-negative number`);
					}
				}
			}

			// Update the result with new scores
			const updateResult = db.prepare(
				`
      UPDATE tournament_results SET
        knockdowns_earned = ?,
        distance_earned = ?,
        speed_earned = ?,
        woods_earned = ?,
        division = ?
      WHERE id = ?
    `,
			);
			db.transaction(() => {
				updateResult.run(
					knockdowns_earned !== undefined
						? knockdowns_earned
						: result.knockdowns_earned,
					distance_earned !== undefined
						? distance_earned
						: result.distance_earned,
					speed_earned !== undefined ? speed_earned : result.speed_earned,
					woods_earned !== undefined ? woods_earned : result.woods_earned,
					division !== undefined ? division : result.division,
					req.params.id,
				);
				assertDivisionsKnownIfAmateursExcluded(db, result.tournament_id);
			})();

			// Return the updated result with competitor/tournament info for context
			const updatedResult = db
				.prepare(
					`
      SELECT 
        tr.id,
        tr.competitor_id,
        tr.tournament_id,
        tr.knockdowns_earned,
        tr.distance_earned,
        tr.speed_earned,
        tr.woods_earned,
        tr.division,
        c.name as competitor_name,
        t.name as tournament_name,
        t.date as tournament_date
      FROM tournament_results tr
      JOIN competitors c ON tr.competitor_id = c.id
      JOIN tournaments t ON tr.tournament_id = t.id
      WHERE tr.id = ?
    `,
				)
				.get(req.params.id);

			res.json(updatedResult);
		}),
	);

	// DELETE /api/rankings/results/:id — admin deletes an individual result
	router.delete(
		'/results/:id',
		authenticate,
		requireAdmin,
		asyncHandler((req, res) => {
			// Get the result info before deleting for response context
			const result = db
				.prepare(
					`
      SELECT 
        tr.id,
        tr.competitor_id,
        tr.tournament_id,
        c.name as competitor_name,
        t.name as tournament_name,
        t.date as tournament_date
      FROM tournament_results tr
      JOIN competitors c ON tr.competitor_id = c.id
      JOIN tournaments t ON tr.tournament_id = t.id
      WHERE tr.id = ?
    `,
				)
				.get(req.params.id);

			if (!result) {
				throw new NotFoundError('Tournament result');
			}

			// Delete the result
			db.prepare('DELETE FROM tournament_results WHERE id = ?').run(
				req.params.id,
			);

			res.json({
				success: true,
				deleted: {
					id: result.id,
					competitor_name: result.competitor_name,
					tournament_name: result.tournament_name,
					tournament_date: result.tournament_date,
				},
			});
		}),
	);

	return router;
}

module.exports = createRankingsRouter;
