import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi } from 'vitest';
import SelectCheckbox from './SelectCheckbox';

describe('SelectCheckbox', () => {
	it('uses the label as its accessible name', () => {
		render(
			<SelectCheckbox
				label="Select Alice"
				checked={false}
				onChange={() => {}}
			/>,
		);
		expect(
			screen.getByRole('checkbox', { name: 'Select Alice' }),
		).toBeInTheDocument();
	});

	it('reflects the checked prop', () => {
		render(<SelectCheckbox label="x" checked={true} onChange={() => {}} />);
		expect(screen.getByRole('checkbox')).toBeChecked();
	});

	it('sets the indeterminate property when partially selected', () => {
		render(
			<SelectCheckbox
				label="x"
				checked={false}
				indeterminate
				onChange={() => {}}
			/>,
		);
		expect(screen.getByRole('checkbox').indeterminate).toBe(true);
	});

	it('is not indeterminate once fully checked', () => {
		render(
			<SelectCheckbox label="x" checked indeterminate onChange={() => {}} />,
		);
		expect(screen.getByRole('checkbox').indeterminate).toBe(false);
	});

	it('calls onChange when clicked', async () => {
		const onChange = vi.fn();
		render(<SelectCheckbox label="x" checked={false} onChange={onChange} />);
		await userEvent.click(screen.getByRole('checkbox'));
		expect(onChange).toHaveBeenCalledOnce();
	});
});
