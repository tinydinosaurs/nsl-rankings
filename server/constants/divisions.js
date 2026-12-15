// Pro / amateur / youth divisions. The NSL itself doesn't recognize
// divisions — tournament directors do — so a division is stored per
// tournament result, never on the competitor.
//
// Scoring (see COUNTED_RESULT_SQL in db/rankings.js):
//   pro     — always counts
//   amateur — counts unless the tournament has amateurs_ranked = 0
//   youth   — never counts
const DIVISIONS = ['pro', 'amateur', 'youth'];

// Spreadsheet text → canonical division. Compared after trimming,
// lowercasing, and dropping a trailing period ("Am." → "am"). Real sheets
// use "Pro", "Am", "Amateur", and "Youth"; extend only when a new variant
// shows up. Anything else non-blank must be resolved by the admin in the
// preview, since it might be a youth row that mustn't count.
// NOTE: keep in sync with the "Division column" section of
// client/src/pages/HelpPage/HelpPage.jsx.
const DIVISION_ALIASES = {
	pro: 'pro',
	am: 'amateur',
	amateur: 'amateur',
	youth: 'youth',
};

/**
 * Parse a spreadsheet cell into 'pro' | 'amateur' | 'youth' | null.
 * Returns null for blank or unrecognized text — callers decide whether
 * that's harmless or must be resolved (see csvParser.js).
 */
function parseDivisionText(raw) {
	if (raw === undefined || raw === null) return null;
	const v = String(raw).trim().toLowerCase().replace(/\.$/, '');
	return DIVISION_ALIASES[v] ?? null;
}

/**
 * True when `value` is acceptable as a stored division: one of DIVISIONS,
 * or null (tournament had no divisions / not specified).
 */
function isValidDivision(value) {
	return value === null || DIVISIONS.includes(value);
}

module.exports = {
	DIVISIONS,
	DIVISION_ALIASES,
	parseDivisionText,
	isValidDivision,
};
