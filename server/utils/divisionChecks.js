const { ValidationError } = require('../middleware/errors');

/**
 * Throws a ValidationError when the tournament has amateurs_ranked = 0 but
 * some of its results have no division. Used by the upload
 * commit and by the rankings routes that edit tournaments or results.
 */
function assertDivisionsKnownIfAmateursExcluded(db, tournamentId) {
	const t = db
		.prepare('SELECT amateurs_ranked FROM tournaments WHERE id = ?')
		.get(tournamentId);
	if (!t || t.amateurs_ranked) return;
	const missing = db
		.prepare(
			`SELECT c.name FROM tournament_results tr
			 JOIN competitors c ON c.id = tr.competitor_id
			 WHERE tr.tournament_id = ? AND tr.division IS NULL
			 ORDER BY c.name`,
		)
		.all(tournamentId)
		.map((r) => r.name);
	if (missing.length > 0) {
		throw new ValidationError(
			`This tournament doesn't rank amateur scores,so every result needs a division (Pro, Amateur, or Youth). Missing for: ${missing.join(', ')}.`,
			{ missing_division: missing },
		);
	}
}

module.exports = { assertDivisionsKnownIfAmateursExcluded };
