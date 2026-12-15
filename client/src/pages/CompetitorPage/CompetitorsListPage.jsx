import { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
	useReactTable,
	getCoreRowModel,
	getSortedRowModel,
	getFilteredRowModel,
	getPaginationRowModel,
	flexRender,
	createColumnHelper,
} from '@tanstack/react-table';
import api from '../../utils/api.js';
import Badge from '../../components/shared/Badge/Badge.jsx';
import ConfirmDialog from '../../components/shared/ConfirmDialog/ConfirmDialog.jsx';
import PageHeader from '../../components/shared/PageHeader/PageHeader.jsx';
import EmptyState from '../../components/shared/EmptyState/EmptyState.jsx';
import Checkbox from '../../components/shared/Checkbox/Checkbox.jsx';
import AddCompetitorModal from '../../components/shared/AddCompetitorModal/AddCompetitorModal.jsx';
import SelectCheckbox from '../../components/shared/SelectCheckbox/SelectCheckbox.jsx';
import BulkActionBar from '../../components/shared/BulkActionBar/BulkActionBar.jsx';
import summarizeNames from '../../utils/summarizeNames.js';
import './CompetitorsListPage.css';

const columnHelper = createColumnHelper();

function EmailStatusBadge({ competitor }) {
	return competitor.has_placeholder_email ? (
		<Badge text="Placeholder Email" variant="warning" />
	) : (
		<Badge text="Email Verified" variant="success" />
	);
}

function MemberBadge({ competitor }) {
	return competitor.is_member ? (
		<Badge text="Member" variant="success" />
	) : (
		<Badge text="Non-member" variant="neutral" />
	);
}

export default function CompetitorsListPage() {
	const [data, setData] = useState([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState('');
	const [sorting, setSorting] = useState([{ id: 'name', desc: false }]);
	const [filtering, setFiltering] = useState('');
	const [showPlaceholdersOnly, setShowPlaceholdersOnly] = useState(false);
	const [membershipFilter, setMembershipFilter] = useState('all'); // 'all' | 'members' | 'non-members'
	const [showAddModal, setShowAddModal] = useState(false);
	const [confirmTarget, setConfirmTarget] = useState(null);
	const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 20 });
	// Keyed by competitor id (see getRowId). Cleared whenever the visible set
	// changes so a hidden row can never be deleted by accident.
	const [rowSelection, setRowSelection] = useState({});
	const [confirmBulk, setConfirmBulk] = useState(false);
	const navigate = useNavigate();

	const loadCompetitors = async () => {
		setLoading(true);
		try {
			const endpoint = showPlaceholdersOnly
				? '/rankings/competitors?filter=placeholder-emails'
				: '/rankings/competitors';
			const res = await api.get(endpoint);
			setData(res.data);
			setRowSelection({});
			setError('');
		} catch (_err) {
			setError('Failed to load competitors');
		} finally {
			setLoading(false);
		}
	};

	useEffect(() => {
		loadCompetitors();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [showPlaceholdersOnly]);

	const handleDelete = (competitor) => {
		setConfirmTarget(competitor);
	};

	const handleDeleteConfirmed = async () => {
		try {
			await api.delete(`/rankings/competitors/${confirmTarget.id}`);
			setConfirmTarget(null);
			loadCompetitors();
		} catch (err) {
			setError(err.response?.data?.error || 'Failed to delete competitor');
			setConfirmTarget(null);
		}
	};

	const handleBulkDeleteConfirmed = async () => {
		const ids = Object.keys(rowSelection).map(Number);
		setConfirmBulk(false);
		try {
			await api.post('/rankings/competitors/bulk-delete', { ids });
			loadCompetitors();
		} catch (err) {
			setError(err.response?.data?.error || 'Failed to delete competitors');
		}
	};

	const columns = useMemo(
		() => [
			columnHelper.display({
				id: 'select',
				header: ({ table }) => (
					<SelectCheckbox
						label="Select all competitors"
						checked={table.getIsAllRowsSelected()}
						indeterminate={table.getIsSomeRowsSelected()}
						onChange={table.getToggleAllRowsSelectedHandler()}
					/>
				),
				cell: ({ row }) => (
					<SelectCheckbox
						label={`Select ${row.original.name}`}
						checked={row.getIsSelected()}
						onChange={row.getToggleSelectedHandler()}
					/>
				),
				enableSorting: false,
			}),
			columnHelper.accessor('name', {
				header: 'Name',
				cell: (info) => (
					<button
						className="competitor-link"
						onClick={() =>
							navigate(`/admin/competitors/${info.row.original.id}`)
						}
					>
						{info.getValue()}
					</button>
				),
			}),
			columnHelper.accessor('email', {
				header: 'Email Status',
				cell: (info) => <EmailStatusBadge competitor={info.row.original} />,
				enableSorting: false,
			}),
			columnHelper.accessor('is_member', {
				header: 'Membership',
				cell: (info) => <MemberBadge competitor={info.row.original} />,
				sortingFn: (a, b) =>
					Number(b.original.is_member) - Number(a.original.is_member),
			}),
			columnHelper.accessor('total_score', {
				header: 'Total Score',
				cell: (info) => {
					const value = info.getValue();
					if (value === null || value === 0)
						return <span className="score-null">—</span>;
					return <span className="score-value">{value.toFixed(1)}</span>;
				},
			}),
			columnHelper.accessor('tournament_count', {
				header: 'Tournaments',
				cell: (info) => {
					const count = info.getValue();
					return <span className="tournament-count">{count}</span>;
				},
			}),
			columnHelper.display({
				id: 'actions',
				header: 'Actions',
				cell: (info) => (
					<button
						className="btn btn-sm btn-danger"
						onClick={() => handleDelete(info.row.original)}
					>
						Delete
					</button>
				),
				enableSorting: false,
			}),
		],
		[navigate],
	);

	const table = useReactTable({
		data: useMemo(() => {
			if (membershipFilter === 'members')
				return data.filter((c) => c.is_member);
			if (membershipFilter === 'non-members')
				return data.filter((c) => !c.is_member);
			return data;
		}, [data, membershipFilter]),
		columns,
		state: {
			sorting,
			globalFilter: filtering,
			pagination,
			rowSelection,
		},
		getRowId: (row) => String(row.id),
		enableRowSelection: true,
		onRowSelectionChange: setRowSelection,
		onSortingChange: setSorting,
		onGlobalFilterChange: (value) => {
			setFiltering(value);
			setRowSelection({});
		},
		onPaginationChange: setPagination,
		getCoreRowModel: getCoreRowModel(),
		getSortedRowModel: getSortedRowModel(),
		getFilteredRowModel: getFilteredRowModel(),
		getPaginationRowModel: getPaginationRowModel(),
	});

	const selectedRows = table.getSelectedRowModel().rows.map((r) => r.original);
	const selectedResultCount = selectedRows.reduce(
		(sum, c) => sum + (c.tournament_count || 0),
		0,
	);

	if (loading) return <div className="page-loading">Loading competitors…</div>;

	return (
		<div className="competitors-list-page">
			<PageHeader
				title="Competitors"
				subtitle={`${data.length} competitors`}
				action={
					<button
						className="btn btn-primary"
						onClick={() => setShowAddModal(true)}
					>
						Add Competitor
					</button>
				}
			/>

			{error && <div className="alert alert-error">{error}</div>}

			<div className="page-controls">
				<div className="search-controls">
					<input
						type="text"
						placeholder="Search competitors..."
						value={filtering}
						onChange={(e) => {
							setFiltering(e.target.value);
							setRowSelection({});
						}}
						className="search-input"
					/>
				</div>

				<div className="filter-controls">
					<label className="checkbox-label">
						Membership:&nbsp;
						<select
							value={membershipFilter}
							onChange={(e) => {
								setMembershipFilter(e.target.value);
								setRowSelection({});
							}}
						>
							<option value="all">All</option>
							<option value="members">Members only</option>
							<option value="non-members">Non-members only</option>
						</select>
					</label>
					<Checkbox
						label="Show only placeholder emails"
						checked={showPlaceholdersOnly}
						onChange={(e) => {
							setShowPlaceholdersOnly(e.target.checked);
							setRowSelection({});
						}}
					/>
				</div>
			</div>

			{data.length === 0 ? (
				<EmptyState
					message={
						showPlaceholdersOnly
							? 'No competitors with placeholder emails found.'
							: filtering
								? 'No competitors match your search.'
								: 'No competitors yet. Add some competitors to get started.'
					}
				/>
			) : (
				<>
					<BulkActionBar
						count={selectedRows.length}
						noun="competitor"
						onDelete={() => setConfirmBulk(true)}
						onClear={() => setRowSelection({})}
					/>
					<div className="table-wrapper card">
						<table className="competitors-table">
							<thead>
								{table.getHeaderGroups().map((hg) => (
									<tr key={hg.id}>
										{hg.headers.map((header) => (
											<th
												key={header.id}
												onClick={header.column.getToggleSortingHandler()}
												className={header.column.getCanSort() ? 'sortable' : ''}
											>
												{flexRender(
													header.column.columnDef.header,
													header.getContext(),
												)}
												{header.column.getIsSorted() === 'asc' && ' ↑'}
												{header.column.getIsSorted() === 'desc' && ' ↓'}
											</th>
										))}
									</tr>
								))}
							</thead>
							<tbody>
								{table.getRowModel().rows.map((row) => (
									<tr key={row.id}>
										{row.getVisibleCells().map((cell) => (
											<td
												key={cell.id}
												className={
													cell.column.id === 'select'
														? 'select-cell'
														: undefined
												}
											>
												{flexRender(
													cell.column.columnDef.cell,
													cell.getContext(),
												)}
											</td>
										))}
									</tr>
								))}
							</tbody>
						</table>
					</div>

					{table.getFilteredRowModel().rows.length > 0 && (
						<div className="pagination-bar">
							<span className="pagination-info">
								Showing {pagination.pageIndex * pagination.pageSize + 1}–
								{Math.min(
									(pagination.pageIndex + 1) * pagination.pageSize,
									table.getFilteredRowModel().rows.length,
								)}{' '}
								of {table.getFilteredRowModel().rows.length}
							</span>

							<div className="pagination-controls">
								<select
									className="pagination-size"
									aria-label="Rows per page"
									value={pagination.pageSize}
									onChange={(e) => table.setPageSize(Number(e.target.value))}
								>
									{[10, 20, 50].map((size) => (
										<option key={size} value={size}>
											{size} per page
										</option>
									))}
								</select>
								{table.getPageCount() > 1 && (
									<>
										<button
											className="btn btn-sm btn-secondary"
											onClick={() => table.previousPage()}
											disabled={!table.getCanPreviousPage()}
										>
											← Prev
										</button>
										<span className="pagination-page">
											Page {pagination.pageIndex + 1} of {table.getPageCount()}
										</span>
										<button
											className="btn btn-sm btn-secondary"
											onClick={() => table.nextPage()}
											disabled={!table.getCanNextPage()}
										>
											Next →
										</button>
									</>
								)}
							</div>
						</div>
					)}
				</>
			)}

			<AddCompetitorModal
				isOpen={showAddModal}
				onClose={() => setShowAddModal(false)}
				onAdd={loadCompetitors}
			/>
			<ConfirmDialog
				isOpen={confirmTarget !== null}
				title="Delete Competitor"
				message={
					confirmTarget
						? `Delete "${confirmTarget.name}"${confirmTarget.tournament_count > 0 ? ` and ${confirmTarget.tournament_count} tournament result(s)` : ''}? This cannot be undone.`
						: ''
				}
				confirmLabel="Delete"
				onConfirm={handleDeleteConfirmed}
				onCancel={() => setConfirmTarget(null)}
			/>
			<ConfirmDialog
				isOpen={confirmBulk}
				title="Delete Competitors"
				message={`Delete ${selectedRows.length} competitor${selectedRows.length === 1 ? '' : 's'}${selectedResultCount > 0 ? ` and their ${selectedResultCount} tournament result(s)` : ''}? ${summarizeNames(selectedRows.map((c) => c.name))} This cannot be undone.`}
				confirmLabel={`Delete ${selectedRows.length}`}
				onConfirm={handleBulkDeleteConfirmed}
				onCancel={() => setConfirmBulk(false)}
			/>
		</div>
	);
}
