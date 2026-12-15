import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi } from 'vitest';
import DivisionSelect from './DivisionSelect';

describe('DivisionSelect', () => {
	it('shows the empty option plus Pro, Amateur, and Youth', () => {
		render(
			<DivisionSelect label="Division" value={null} onChange={() => {}} />,
		);
		const options = screen.getAllByRole('option').map((o) => o.textContent);
		expect(options).toEqual(['None', 'Pro', 'Amateur', 'Youth']);
	});

	it('uses a custom empty label', () => {
		render(
			<DivisionSelect
				label="Division"
				value={null}
				emptyLabel="Choose…"
				onChange={() => {}}
			/>,
		);
		expect(screen.getByRole('option', { name: 'Choose…' })).toBeInTheDocument();
	});

	it('reflects the current value', () => {
		render(
			<DivisionSelect label="Division" value="amateur" onChange={() => {}} />,
		);
		expect(screen.getByRole('combobox', { name: 'Division' })).toHaveValue(
			'amateur',
		);
	});

	it('calls onChange with the division key', async () => {
		const onChange = vi.fn();
		render(
			<DivisionSelect label="Division" value={null} onChange={onChange} />,
		);
		await userEvent.selectOptions(screen.getByRole('combobox'), 'pro');
		expect(onChange).toHaveBeenCalledWith('pro');
	});

	it('calls onChange with null when the empty option is chosen', async () => {
		const onChange = vi.fn();
		render(<DivisionSelect label="Division" value="pro" onChange={onChange} />);
		await userEvent.selectOptions(screen.getByRole('combobox'), '');
		expect(onChange).toHaveBeenCalledWith(null);
	});
});
