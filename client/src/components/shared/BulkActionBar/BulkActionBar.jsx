import './BulkActionBar.css';

/**
 * Toolbar shown above a table while one or more rows are selected.
 * Renders nothing when `count` is 0.
 *
 * `noun` is the singular row name ("competitor"); an "s" is appended when
 * more than one row is selected.
 */
export default function BulkActionBar({ count, noun, onDelete, onClear }) {
	if (count === 0) return null;
	const label = `${count} ${noun}${count === 1 ? '' : 's'} selected`;

	return (
		<div className="bulk-action-bar" role="region" aria-label="Bulk actions">
			<span className="bulk-action-count" aria-live="polite">
				{label}
			</span>
			<div className="bulk-action-buttons">
				<button className="btn btn-sm btn-secondary" onClick={onClear}>
					Clear selection
				</button>
				<button className="btn btn-sm btn-danger" onClick={onDelete}>
					Delete selected
				</button>
			</div>
		</div>
	);
}
