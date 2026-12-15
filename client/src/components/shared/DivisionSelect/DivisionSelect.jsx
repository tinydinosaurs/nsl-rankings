import { DIVISIONS, DIVISION_LABELS } from '../../../constants/divisions.js';

/**
 * Pro / Amateur picker for a single tournament result.
 *
 * `value` is 'pro' | 'amateur' | null. The empty option maps to null and is
 * labeled by `emptyLabel` — "None" when a division is optional, or a prompt
 * like "Choose…" when one is required (pass `required`).
 */
export default function DivisionSelect({
	id,
	value,
	onChange,
	label,
	emptyLabel = 'None',
	required = false,
	disabled = false,
}) {
	return (
		<select
			id={id}
			aria-label={label}
			value={value ?? ''}
			required={required}
			disabled={disabled}
			onChange={(e) => onChange(e.target.value || null)}
		>
			<option value="">{emptyLabel}</option>
			{DIVISIONS.map((d) => (
				<option key={d} value={d}>
					{DIVISION_LABELS[d]}
				</option>
			))}
		</select>
	);
}
