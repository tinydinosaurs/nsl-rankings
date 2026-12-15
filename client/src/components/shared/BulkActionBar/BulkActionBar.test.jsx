import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi } from 'vitest';
import BulkActionBar from './BulkActionBar';

describe('BulkActionBar', () => {
	it('renders nothing when count is 0', () => {
		const { container } = render(
			<BulkActionBar
				count={0}
				noun="competitor"
				onDelete={vi.fn()}
				onClear={vi.fn()}
			/>,
		);
		expect(container).toBeEmptyDOMElement();
	});

	it('uses the singular noun for one selected row', () => {
		render(
			<BulkActionBar
				count={1}
				noun="competitor"
				onDelete={vi.fn()}
				onClear={vi.fn()}
			/>,
		);
		expect(screen.getByText('1 competitor selected')).toBeInTheDocument();
	});

	it('pluralizes the noun for several selected rows', () => {
		render(
			<BulkActionBar
				count={3}
				noun="tournament"
				onDelete={vi.fn()}
				onClear={vi.fn()}
			/>,
		);
		expect(screen.getByText('3 tournaments selected')).toBeInTheDocument();
	});

	it('calls onDelete when "Delete selected" is clicked', async () => {
		const onDelete = vi.fn();
		render(
			<BulkActionBar
				count={2}
				noun="competitor"
				onDelete={onDelete}
				onClear={vi.fn()}
			/>,
		);
		await userEvent.click(
			screen.getByRole('button', { name: 'Delete selected' }),
		);
		expect(onDelete).toHaveBeenCalledOnce();
	});

	it('calls onClear when "Clear selection" is clicked', async () => {
		const onClear = vi.fn();
		render(
			<BulkActionBar
				count={2}
				noun="competitor"
				onDelete={vi.fn()}
				onClear={onClear}
			/>,
		);
		await userEvent.click(
			screen.getByRole('button', { name: 'Clear selection' }),
		);
		expect(onClear).toHaveBeenCalledOnce();
	});
});
