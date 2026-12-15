// Pro / amateur / youth divisions. Mirrors server/constants/divisions.js.
// A division belongs to a tournament result, never to the competitor: the
// NSL doesn't recognize divisions, tournament directors do.
export const DIVISIONS = ['pro', 'amateur', 'youth'];

export const DIVISION_LABELS = {
	pro: 'Pro',
	amateur: 'Amateur',
	youth: 'Youth',
};

/**
 * Whether a result in `division` counts toward rankings at a tournament
 * whose "Rank amateur scores" setting is `amateursRanked`. Mirrors
 * isResultCounted in server/db/rankings.js:
 *   youth   — never counts
 *   amateur — counts only when amateurs are ranked
 *   pro / none — always counts
 */
export function isDivisionCounted(division, amateursRanked) {
	if (division === 'youth') return false;
	return !(division === 'amateur' && !amateursRanked);
}

/** Label for a row whose score is stored but excluded from rankings. */
export function notCountedLabel(division) {
	return division === 'youth'
		? 'Not counted: youth division'
		: 'Not counted: amateur rules';
}

// Where "How rankings are calculated" links point from admin pages.
export const SCORING_HELP_PATH = '/admin/help#scoring';
