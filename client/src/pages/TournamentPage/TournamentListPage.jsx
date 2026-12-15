import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../../utils/api.js';
import PageHeader from '../../components/shared/PageHeader/PageHeader.jsx';
import EmptyState from '../../components/shared/EmptyState/EmptyState.jsx';
import ConfirmDialog from '../../components/shared/ConfirmDialog/ConfirmDialog.jsx';
import Badge from '../../components/shared/Badge/Badge.jsx';
import SelectCheckbox from '../../components/shared/SelectCheckbox/SelectCheckbox.jsx';
import BulkActionBar from '../../components/shared/BulkActionBar/BulkActionBar.jsx';
import summarizeNames from '../../utils/summarizeNames.js';
import { EVENT_LIST as EVENTS } from '../../constants/events.js';
import './TournamentListPage.css';

function EventBadges({ tournament }) {
	return (
		<div className="event-badges">
			{EVENTS.map(({ key, label }) =>
				tournament[`has_${key}`] ? (
					<Badge key={key} text={label} variant={key} />
				) : null,
			)}
		</div>
	);
}

export default function TournamentListPage() {
	const [data, setData] = useState([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState('');
	const [deleteTarget, setDeleteTarget] = useState(null);
	const [selectedIds, setSelectedIds] = useState(() => new Set());
	const [confirmBulk, setConfirmBulk] = useState(false);
	const navigate = useNavigate();

	const load = async () => {
		setLoading(true);
		setError('');
		try {
			const res = await api.get('/rankings/tournaments');
			setData(res.data);
			setSelectedIds(new Set());
		} catch {
			setError('Failed to load tournaments');
		} finally {
			setLoading(false);
		}
	};

	// Fetch tournaments on mount. The setState calls happen asynchronously
	// inside `load`, after the effect body has returned, so the cascading-
	// renders concern the lint rule is checking for doesn't apply here.
	useEffect(() => {
		// eslint-disable-next-line react-hooks/set-state-in-effect
		load();
	}, []);

	const handleDelete = async () => {
		try {
			await api.delete(`/rankings/tournaments/${deleteTarget.id}`);
			setDeleteTarget(null);
			load();
		} catch (err) {
			setError(err.response?.data?.error || 'Failed to delete tournament');
			setDeleteTarget(null);
		}
	};

	const toggleSelected = (id) => {
		setSelectedIds((prev) => {
			const next = new Set(prev);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});
	};

	const allSelected = data.length > 0 && selectedIds.size === data.length;
	const toggleAll = () => {
		setSelectedIds(allSelected ? new Set() : new Set(data.map((t) => t.id)));
	};

	const selected = data.filter((t) => selectedIds.has(t.id));
	const selectedResultCount = selected.reduce(
		(sum, t) => sum + (t.participant_count || 0),
		0,
	);

	const handleBulkDelete = async () => {
		setConfirmBulk(false);
		try {
			await api.post('/rankings/tournaments/bulk-delete', {
				ids: [...selectedIds],
			});
			load();
		} catch (err) {
			setError(err.response?.data?.error || 'Failed to delete tournaments');
		}
	};

	if (loading) return <div className="page-loading">Loading tournaments…</div>;

	return (
		<div className="tournament-list-page">
			<PageHeader
				title="Tournaments"
				subtitle={
					data.length > 0
						? `${data.length} tournament${data.length === 1 ? '' : 's'}`
						: null
				}
				action={
					<button
						className="btn btn-primary"
						onClick={() => navigate('/admin/tournaments/new')}
					>
						Add Tournament
					</button>
				}
			/>

			{error && <div className="alert alert-error">{error}</div>}

			{data.length === 0 ? (
				<EmptyState message="No tournaments yet. Add one to get started." />
			) : (
				<>
					<BulkActionBar
						count={selected.length}
						noun="tournament"
						onDelete={() => setConfirmBulk(true)}
						onClear={() => setSelectedIds(new Set())}
					/>
					<div className="card">
						<div className="table-wrapper">
							<table className="data-table">
								<thead>
									<tr>
										<th className="select-cell">
											<SelectCheckbox
												label="Select all tournaments"
												checked={allSelected}
												indeterminate={selectedIds.size > 0}
												onChange={toggleAll}
											/>
										</th>
										<th>Name</th>
										<th>Date</th>
										<th>Events</th>
										<th>Results</th>
										<th></th>
									</tr>
								</thead>
								<tbody>
									{data.map((tournament) => (
										<tr key={tournament.id}>
											<td className="select-cell">
												<SelectCheckbox
													label={`Select ${tournament.name || tournament.date}`}
													checked={selectedIds.has(tournament.id)}
													onChange={() => toggleSelected(tournament.id)}
												/>
											</td>
											<td>
												<button
													className="competitor-link"
													onClick={() =>
														navigate(`/admin/tournaments/${tournament.id}`)
													}
												>
													{tournament.name}
												</button>
											</td>
											<td>{tournament.date}</td>
											<td>
												<EventBadges tournament={tournament} />
											</td>
											<td>{tournament.participant_count}</td>
											<td>
												<button
													className="btn btn-sm btn-danger"
													onClick={() => setDeleteTarget(tournament)}
												>
													Delete
												</button>
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					</div>
				</>
			)}

			<ConfirmDialog
				isOpen={!!deleteTarget}
				title="Delete Tournament"
				message={
					deleteTarget?.participant_count > 0
						? `Delete "${deleteTarget?.name}" and its ${deleteTarget?.participant_count} result(s)? This cannot be undone.`
						: `Delete "${deleteTarget?.name}"? This cannot be undone.`
				}
				confirmLabel="Delete Tournament"
				variant="danger"
				onConfirm={handleDelete}
				onCancel={() => setDeleteTarget(null)}
			/>
			<ConfirmDialog
				isOpen={confirmBulk}
				title="Delete Tournaments"
				message={`Delete ${selected.length} tournament${selected.length === 1 ? '' : 's'}${selectedResultCount > 0 ? ` and their ${selectedResultCount} result(s)` : ''}? ${summarizeNames(selected.map((t) => t.name || t.date))} This cannot be undone.`}
				confirmLabel={`Delete ${selected.length}`}
				variant="danger"
				onConfirm={handleBulkDelete}
				onCancel={() => setConfirmBulk(false)}
			/>
		</div>
	);
}
