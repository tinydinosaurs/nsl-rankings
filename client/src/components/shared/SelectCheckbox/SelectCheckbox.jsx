import { useEffect, useRef } from 'react';
import './SelectCheckbox.css';

/**
 * Bare checkbox for selecting table rows (or all rows, from a header cell).
 *
 * Unlike the shared `Checkbox`, it has no visible label. `label` is required
 * and becomes the aria-label so screen readers announce which row it selects.
 * `indeterminate` shows the "some but not all selected" state, which can
 * only be set from JavaScript, not as an HTML attribute.
 */
export default function SelectCheckbox({
	label,
	checked,
	indeterminate = false,
	onChange,
	disabled = false,
}) {
	const ref = useRef(null);

	useEffect(() => {
		if (ref.current) ref.current.indeterminate = indeterminate && !checked;
	}, [indeterminate, checked]);

	return (
		<input
			ref={ref}
			type="checkbox"
			className="select-checkbox"
			aria-label={label}
			checked={checked}
			onChange={onChange}
			disabled={disabled}
		/>
	);
}
