/**
 * Short, readable list of names for confirm dialogs, e.g.
 * "(Alice, Bob, Carmen, Dana, Eve and 4 more)".
 * Shows up to `max` names, then a count of the rest.
 */
export default function summarizeNames(names, max = 5) {
	if (names.length <= max) return `(${names.join(', ')})`;
	return `(${names.slice(0, max).join(', ')} and ${names.length - max} more)`;
}
