import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

vi.mock('../../utils/api.js', () => ({
	default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

import api from '../../utils/api.js';
import CompetitorDetailPage from './CompetitorDetailPage.jsx';

const result = (overrides) => ({
	result_id: 1,
	tournament_id: 1,
	tournament_name: 'Spring Classic',
	tournament_date: '2026-03-01',
	tournament_rank: 4,
	knockdowns_earned: 80,
	distance_earned: 70,
	speed_earned: 60,
	woods_earned: 50,
	division: null,
	counted: true,
	...overrides,
});

const mockHistory = (results) =>
	api.get.mockResolvedValue({
		data: {
			competitor: {
				id: 1,
				name: 'Alex Rivera',
				email: 'alex@example.com',
				is_member: 1,
			},
			results,
			scores: {
				knockdowns: 80,
				distance: 70,
				speed: 60,
				woods: 50,
				total: 65,
			},
			overallRank: 3,
		},
	});

const renderPage = () =>
	render(
		<MemoryRouter initialEntries={['/admin/competitors/1']}>
			<Routes>
				<Route
					path="/admin/competitors/:id"
					element={<CompetitorDetailPage />}
				/>
			</Routes>
		</MemoryRouter>,
	);

beforeEach(() => {
	api.get.mockReset();
});

describe('CompetitorDetailPage — scores not counted toward rankings', () => {
	it('shows no banner, Division, or Status column when every result counts', async () => {
		mockHistory([result()]);
		renderPage();

		await screen.findByText('Spring Classic');
		expect(
			screen.queryByTestId('excluded-scores-banner'),
		).not.toBeInTheDocument();
		expect(screen.queryByTestId('career-scores-basis')).not.toBeInTheDocument();
		expect(
			screen.queryByRole('columnheader', { name: 'Status' }),
		).not.toBeInTheDocument();
		expect(
			screen.queryByRole('columnheader', { name: 'Division' }),
		).not.toBeInTheDocument();
	});

	it('explains excluded results in a banner that names the tournaments and links to the scoring help', async () => {
		mockHistory([
			result({ result_id: 1, tournament_id: 1, division: 'pro' }),
			result({
				result_id: 2,
				tournament_id: 2,
				tournament_name: 'Fall Open',
				division: 'amateur',
				counted: false,
			}),
		]);
		renderPage();

		const banner = await screen.findByTestId('excluded-scores-banner');
		expect(banner).toHaveTextContent(
			"1 of 2 tournament results doesn't count toward Alex Rivera's ranking.",
		);
		expect(
			within(banner).getByRole('link', { name: 'Fall Open' }),
		).toHaveAttribute('href', '/admin/tournaments/2');
		expect(
			within(banner).getByRole('link', { name: /How rankings are calculated/ }),
		).toHaveAttribute('href', '/admin/help#scoring');
		expect(screen.getByTestId('career-scores-basis')).toHaveTextContent(
			'Based on 1 of 2 tournaments.',
		);
	});

	it('marks which rows were not counted, with division per tournament', async () => {
		mockHistory([
			result({ result_id: 1, tournament_id: 1, division: 'pro' }),
			result({
				result_id: 2,
				tournament_id: 2,
				tournament_name: 'Fall Open',
				division: 'amateur',
				counted: false,
			}),
		]);
		renderPage();

		await screen.findByTestId('excluded-scores-banner');
		const rows = screen.getAllByRole('row');
		const springRow = rows.find((r) => within(r).queryByText('Spring Classic'));
		const fallRow = rows.find(
			(r) => within(r).queryByText('Fall Open') && r.closest('tbody'),
		);

		expect(within(springRow).getByText('Pro')).toBeInTheDocument();
		expect(within(springRow).getByText('Counted')).toBeInTheDocument();
		expect(within(fallRow).getByText('Amateur')).toBeInTheDocument();
		expect(
			within(fallRow).getByText('Not counted: amateur rules'),
		).toBeInTheDocument();
		// Scores stay visible but are styled as not counted.
		expect(within(fallRow).getByText('80')).toHaveClass('score-not-counted');
		expect(within(springRow).getByText('80')).not.toHaveClass(
			'score-not-counted',
		);
	});

	it('summarizes instead of listing when more than three results are excluded', async () => {
		mockHistory(
			[1, 2, 3, 4].map((n) =>
				result({
					result_id: n,
					tournament_id: n,
					tournament_name: `T${n}`,
					division: 'amateur',
					counted: false,
				}),
			),
		);
		renderPage();

		const banner = await screen.findByTestId('excluded-scores-banner');
		expect(banner).toHaveTextContent("They're marked in the history below.");
		expect(within(banner).queryByRole('link', { name: 'T1' })).toBeNull();
	});

	it('labels youth results and explains why they never count', async () => {
		mockHistory([
			result({ result_id: 1, tournament_id: 1, division: 'pro' }),
			result({
				result_id: 2,
				tournament_id: 2,
				tournament_name: 'Junior Cup',
				division: 'youth',
				counted: false,
			}),
		]);
		renderPage();

		const banner = await screen.findByTestId('excluded-scores-banner');
		expect(banner).toHaveTextContent('Youth division scores never count.');
		expect(banner).not.toHaveTextContent(/Amateur scores/);
		expect(screen.getByText('Not counted: youth division')).toBeInTheDocument();
		expect(screen.getByText('Youth')).toBeInTheDocument();
	});
});
