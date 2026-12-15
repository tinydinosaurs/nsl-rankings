// === server/db/rankings.js ===
const db = require('./database');
const { EVENTS } = require('../constants/events');

/**
 * A result counts toward rankings unless:
 *   - it's a youth result (youth never counts), or
 *   - it's an amateur result from a tournament that ran different rules for
 *     pro and amateur (`amateurs_ranked = 0`).
 * Excluded results are skipped entirely, like a `null` event: they never
 * pull an average up or down.
 *
 * SQL fragment for queries that alias tournament_results as `tr` and
 * tournaments as `t`. `IS` / `IS NOT` are null-safe, so results with no
 * division (`NULL`) always count.
 */
const COUNTED_RESULT_SQL = `(tr.division IS NOT 'youth' AND NOT (tr.division IS 'amateur' AND t.amateurs_ranked = 0))`;

/** JS twin of COUNTED_RESULT_SQL, for rows already loaded. */
function isResultCounted(division, amateursRanked) {
	if (division === 'youth') return false;
	return !(division === 'amateur' && !amateursRanked);
}

/**
 * Compute a single event score for one competitor.
 * Returns the average of (earned / total * 100) across all tournaments
 * where that event was present (has_<event> = 1 AND earned is not null)
 * and the result counts (see COUNTED_RESULT_SQL).
 */
function computeEventScore(competitorId, event, dbInstance = db) {
	if (!EVENTS.includes(event)) throw new Error(`Invalid event: ${event}`);
	const rows = dbInstance
		.prepare(
			`
    SELECT
      tr.${event}_earned AS earned,
      t.total_points_${event} AS total
    FROM tournament_results tr
    JOIN tournaments t ON t.id = tr.tournament_id
    WHERE tr.competitor_id = ?
      AND t.has_${event} = 1
      AND tr.${event}_earned IS NOT NULL
      AND ${COUNTED_RESULT_SQL}
  `,
		)
		.all(competitorId);

	if (rows.length === 0) return null;

	const scores = rows
		.filter((r) => r.total > 0)
		.map((r) => (r.earned / r.total) * 100);
	if (scores.length === 0) return null;
	return scores.reduce((a, b) => a + b, 0) / scores.length;
}

/**
 * Compute all scores for a single competitor.
 * Returns { knockdowns, distance, speed, woods, total }
 * Missing events are null individually but treated as 0 in total.
 */
function computeCompetitorScores(competitorId, dbInstance = db) {
	const scores = {};
	for (const event of EVENTS) {
		scores[event] = computeEventScore(competitorId, event, dbInstance);
	}

	// Total is always / 4, null events count as 0
	const total = EVENTS.reduce((sum, e) => sum + (scores[e] ?? 0), 0) / 4;
	scores.total = total;

	return scores;
}

/**
 * Compute full rankings: all members with their scores, sorted by total desc.
 * Non-members are excluded entirely. Admins manage non-members through the
 * competitor list, but they don't appear on any leaderboard.
 *
 * Competitors with zero *counted* tournament_results rows are also excluded —
 * no results means no ranking. That includes someone whose only results are
 * excluded amateur scores. They still show up in admin views; they just don't
 * get a spot (or a rank-with-zero) on the leaderboard.
 */
function computeRankings(dbInstance = db) {
	const competitors = dbInstance
		.prepare(
			`SELECT id, name FROM competitors
       WHERE is_member = 1
         AND EXISTS (
           SELECT 1 FROM tournament_results tr
           JOIN tournaments t ON t.id = tr.tournament_id
           WHERE tr.competitor_id = competitors.id
             AND ${COUNTED_RESULT_SQL}
         )
       ORDER BY name`,
		)
		.all();

	const rankings = competitors.map((c) => {
		const scores = computeCompetitorScores(c.id, dbInstance);
		return {
			id: c.id,
			name: c.name,
			...scores,
		};
	});

	// Sort by total score descending
	rankings.sort((a, b) => b.total - a.total);

	// Assign rank (ties share the same rank)
	let rank = 1;
	for (let i = 0; i < rankings.length; i++) {
		if (i > 0 && rankings[i].total !== rankings[i - 1].total) {
			rank = i + 1;
		}
		rankings[i].rank = rank;
	}

	return rankings;
}

/**
 * Get full tournament history for a single competitor.
 */
function getCompetitorHistory(competitorId, dbInstance = db) {
	const results = dbInstance
		.prepare(
			`
    SELECT
      t.id AS tournament_id,
      t.name AS tournament_name,
      t.date AS tournament_date,
      t.has_knockdowns, t.has_distance, t.has_speed, t.has_woods,
      t.total_points_knockdowns, t.total_points_distance,
      t.total_points_speed, t.total_points_woods,
      tr.knockdowns_earned, tr.distance_earned,
      tr.speed_earned, tr.woods_earned,
      tr.division, t.amateurs_ranked
    FROM tournament_results tr
    JOIN tournaments t ON t.id = tr.tournament_id
    WHERE tr.competitor_id = ?
    ORDER BY t.date ASC
  `,
		)
		.all(competitorId);

	return results.map((r) => {
		const eventScores = {};
		for (const event of EVENTS) {
			if (r[`has_${event}`] && r[`${event}_earned`] !== null) {
				eventScores[event] =
					(r[`${event}_earned`] / r[`total_points_${event}`]) * 100;
			} else {
				eventScores[event] = null;
			}
		}
		return {
			tournament_id: r.tournament_id,
			tournament_name: r.tournament_name,
			tournament_date: r.tournament_date,
			division: r.division,
			counted: isResultCounted(r.division, r.amateurs_ranked),
			...eventScores,
		};
	});
}

module.exports = {
	computeRankings,
	computeCompetitorScores,
	getCompetitorHistory,
	isResultCounted,
	COUNTED_RESULT_SQL,
	EVENTS,
};
