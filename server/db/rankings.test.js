import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import {
	computeCompetitorScores,
	computeRankings,
	getCompetitorHistory,
	isResultCounted,
} from './rankings.js';

describe('Rankings - Core Business Logic', () => {
	let db;

	beforeEach(() => {
		// In-memory DB for testing
		db = new Database(':memory:');

		// Create minimal schema
		db.exec(`
      CREATE TABLE competitors (id INTEGER PRIMARY KEY, name TEXT, is_member INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE tournaments (
        id INTEGER PRIMARY KEY, name TEXT, date TEXT,
        total_points_knockdowns REAL DEFAULT 120,
        total_points_distance REAL DEFAULT 120, 
        total_points_speed REAL DEFAULT 120,
        total_points_woods REAL DEFAULT 120,
        amateurs_ranked INTEGER NOT NULL DEFAULT 1,
        has_knockdowns INTEGER DEFAULT 1,
        has_distance INTEGER DEFAULT 1,
        has_speed INTEGER DEFAULT 1,
        has_woods INTEGER DEFAULT 1
      );
      CREATE TABLE tournament_results (
        competitor_id INTEGER, tournament_id INTEGER,
        knockdowns_earned REAL, distance_earned REAL,
        speed_earned REAL, woods_earned REAL,
        division TEXT CHECK(division IN ('pro', 'amateur', 'youth'))
      );
    `);
	});

	it('computes correct event averages (not running averages)', () => {
		// Setup: competitor with 3 tournaments (need 3+ to distinguish from running avg)
		db.prepare('INSERT INTO competitors (name) VALUES (?)').run('Alice');
		db.prepare(
			`INSERT INTO tournaments (name, date, total_points_knockdowns) 
                VALUES (?, ?, ?)`,
		).run('Tournament 1', '2024-01-01', 100);
		db.prepare(
			`INSERT INTO tournaments (name, date, total_points_knockdowns) 
                VALUES (?, ?, ?)`,
		).run('Tournament 2', '2024-01-02', 200);
		db.prepare(
			`INSERT INTO tournaments (name, date, total_points_knockdowns) 
                VALUES (?, ?, ?)`,
		).run('Tournament 3', '2024-01-03', 150);

		// Alice scores: 80/100=80%, 120/200=60%, 120/150=80%
		db.prepare(
			`INSERT INTO tournament_results 
                (competitor_id, tournament_id, knockdowns_earned) 
                VALUES (?, ?, ?)`,
		).run(1, 1, 80);
		db.prepare(
			`INSERT INTO tournament_results 
                (competitor_id, tournament_id, knockdowns_earned) 
                VALUES (?, ?, ?)`,
		).run(1, 2, 120);
		db.prepare(
			`INSERT INTO tournament_results 
                (competitor_id, tournament_id, knockdowns_earned) 
                VALUES (?, ?, ?)`,
		).run(1, 3, 120);

		const scores = computeCompetitorScores(1, db);

		// True average: (80 + 60 + 80) / 3 = 73.33
		// Running average would be: 80 → (80+60)/2=70 → (70+80)/2=75 (wrong!)
		expect(scores.knockdowns).toBeCloseTo(73.33, 2);
		expect(scores.knockdowns).not.toBe(75); // Explicitly reject running average
		expect(scores.total).toBeCloseTo(73.33 / 4, 2); // Always divide by 4
	});

	it('handles zero participation correctly', () => {
		// Competitor who never participated in any tournaments
		db.prepare('INSERT INTO competitors (name) VALUES (?)').run('Bob');

		const scores = computeCompetitorScores(1, db);

		expect(scores.knockdowns).toBe(null);
		expect(scores.distance).toBe(null);
		expect(scores.speed).toBe(null);
		expect(scores.woods).toBe(null);
		expect(scores.total).toBe(0); // (0 + 0 + 0 + 0) / 4
	});

	it('handles partial participation (some events only)', () => {
		// Competitor participated in knockdowns and distance, not speed/woods
		db.prepare('INSERT INTO competitors (name) VALUES (?)').run('Carol');
		db.prepare('INSERT INTO tournaments (name, date) VALUES (?, ?)').run(
			'Tournament 1',
			'2024-01-01',
		);

		// Only participated in 2 of 4 events
		db.prepare(
			`INSERT INTO tournament_results 
             (competitor_id, tournament_id, knockdowns_earned, distance_earned) 
             VALUES (?, ?, ?, ?)`,
		).run(1, 1, 60, 80); // 60/120=50%, 80/120=66.67%

		const scores = computeCompetitorScores(1, db);

		expect(scores.knockdowns).toBe(50);
		expect(scores.distance).toBeCloseTo(66.67, 2);
		expect(scores.speed).toBe(null);
		expect(scores.woods).toBe(null);
		expect(scores.total).toBeCloseTo((50 + 66.67 + 0 + 0) / 4, 2); // ~29.17
	});

	it('treats earned score of 0 as valid participation (not null)', () => {
		// Competitor participated but scored 0 points
		db.prepare('INSERT INTO competitors (name) VALUES (?)').run('Dave');
		db.prepare('INSERT INTO tournaments (name, date) VALUES (?, ?)').run(
			'Tournament 1',
			'2024-01-01',
		);

		// Scored 0 points (participated but failed)
		db.prepare(
			`INSERT INTO tournament_results 
             (competitor_id, tournament_id, knockdowns_earned) 
             VALUES (?, ?, ?)`,
		).run(1, 1, 0); // 0/120 = 0%

		const scores = computeCompetitorScores(1, db);

		expect(scores.knockdowns).toBe(0); // Not null - they participated!
		expect(scores.total).toBe(0); // (0 + 0 + 0 + 0) / 4
	});

	it('handles single tournament correctly', () => {
		// Ensure true average works with n=1
		db.prepare('INSERT INTO competitors (name) VALUES (?)').run('Eve');
		db.prepare('INSERT INTO tournaments (name, date) VALUES (?, ?)').run(
			'Tournament 1',
			'2024-01-01',
		);

		db.prepare(
			`INSERT INTO tournament_results 
             (competitor_id, tournament_id, knockdowns_earned) 
             VALUES (?, ?, ?)`,
		).run(1, 1, 90); // 90/120 = 75%

		const scores = computeCompetitorScores(1, db);

		expect(scores.knockdowns).toBe(75);
		expect(scores.total).toBe(75 / 4);
	});

	it('handles different total_points per tournament', () => {
		// Each tournament can have different max points
		db.prepare('INSERT INTO competitors (name) VALUES (?)').run('Frank');
		db.prepare(
			`INSERT INTO tournaments (name, date, total_points_knockdowns) 
             VALUES (?, ?, ?)`,
		).run('Tournament 1', '2024-01-01', 100);
		db.prepare(
			`INSERT INTO tournaments (name, date, total_points_knockdowns) 
             VALUES (?, ?, ?)`,
		).run('Tournament 2', '2024-01-02', 300);

		// Same earned points, different totals
		db.prepare(
			`INSERT INTO tournament_results 
             (competitor_id, tournament_id, knockdowns_earned) 
             VALUES (?, ?, ?)`,
		).run(1, 1, 50); // 50/100 = 50%
		db.prepare(
			`INSERT INTO tournament_results 
             (competitor_id, tournament_id, knockdowns_earned) 
             VALUES (?, ?, ?)`,
		).run(1, 2, 150); // 150/300 = 50%

		const scores = computeCompetitorScores(1, db);

		expect(scores.knockdowns).toBe(50); // (50 + 50) / 2 = 50
	});
});

describe('Rankings - Tie-Breaking Logic', () => {
	let db;

	beforeEach(() => {
		// In-memory DB for testing
		db = new Database(':memory:');

		// Create minimal schema
		db.exec(`
      CREATE TABLE competitors (id INTEGER PRIMARY KEY, name TEXT, is_member INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE tournaments (
        id INTEGER PRIMARY KEY, name TEXT, date TEXT,
        total_points_knockdowns REAL DEFAULT 120,
        total_points_distance REAL DEFAULT 120, 
        total_points_speed REAL DEFAULT 120,
        total_points_woods REAL DEFAULT 120,
        amateurs_ranked INTEGER NOT NULL DEFAULT 1,
        has_knockdowns INTEGER DEFAULT 1,
        has_distance INTEGER DEFAULT 1,
        has_speed INTEGER DEFAULT 1,
        has_woods INTEGER DEFAULT 1
      );
      CREATE TABLE tournament_results (
        competitor_id INTEGER, tournament_id INTEGER,
        knockdowns_earned REAL, distance_earned REAL,
        speed_earned REAL, woods_earned REAL,
        division TEXT CHECK(division IN ('pro', 'amateur', 'youth'))
      );
    `);

		// Create a tournament
		db.prepare('INSERT INTO tournaments (name, date) VALUES (?, ?)').run(
			'Test Tournament',
			'2024-01-01',
		);
	});

	it('assigns sequential ranks when no ties exist', () => {
		// Create competitors with different scores
		db.prepare('INSERT INTO competitors (name) VALUES (?), (?), (?), (?)').run(
			'Alice',
			'Bob',
			'Carol',
			'Dave',
		);

		// Alice: 90, Bob: 80, Carol: 70, Dave: 60 knockdowns (all out of 120)
		db.prepare(
			`INSERT INTO tournament_results 
			(competitor_id, tournament_id, knockdowns_earned) 
			VALUES (1, 1, 108), (2, 1, 96), (3, 1, 84), (4, 1, 72)`,
		).run();

		const rankings = computeRankings(db);

		expect(rankings).toHaveLength(4);
		expect(rankings[0].name).toBe('Alice');
		expect(rankings[0].rank).toBe(1);
		expect(rankings[1].name).toBe('Bob');
		expect(rankings[1].rank).toBe(2);
		expect(rankings[2].name).toBe('Carol');
		expect(rankings[2].rank).toBe(3);
		expect(rankings[3].name).toBe('Dave');
		expect(rankings[3].rank).toBe(4);
	});

	it('handles two-way tie at the top (both get rank 1, next gets rank 3)', () => {
		// Alice and Bob tie for first, Carol gets third
		db.prepare('INSERT INTO competitors (name) VALUES (?), (?), (?)').run(
			'Alice',
			'Bob',
			'Carol',
		);

		// Alice: 90%, Bob: 90%, Carol: 70%
		db.prepare(
			`INSERT INTO tournament_results 
			(competitor_id, tournament_id, knockdowns_earned) 
			VALUES (1, 1, 108), (2, 1, 108), (3, 1, 84)`,
		).run();

		const rankings = computeRankings(db);

		expect(rankings).toHaveLength(3);

		// Alice and Bob should both be rank 1 (tied for first)
		const aliceRank = rankings.find((r) => r.name === 'Alice').rank;
		const bobRank = rankings.find((r) => r.name === 'Bob').rank;
		expect(aliceRank).toBe(1);
		expect(bobRank).toBe(1);

		// Carol should be rank 3 (not rank 2, because positions 1 and 2 were "used")
		const carolRank = rankings.find((r) => r.name === 'Carol').rank;
		expect(carolRank).toBe(3);
	});

	it('handles two-way tie in the middle', () => {
		// Alice first, Bob and Carol tied for second/third, Dave fourth
		db.prepare('INSERT INTO competitors (name) VALUES (?), (?), (?), (?)').run(
			'Alice',
			'Bob',
			'Carol',
			'Dave',
		);

		// Alice: 90%, Bob: 80%, Carol: 80%, Dave: 70%
		db.prepare(
			`INSERT INTO tournament_results 
			(competitor_id, tournament_id, knockdowns_earned) 
			VALUES (1, 1, 108), (2, 1, 96), (3, 1, 96), (4, 1, 84)`,
		).run();

		const rankings = computeRankings(db);

		expect(rankings).toHaveLength(4);
		expect(rankings.find((r) => r.name === 'Alice').rank).toBe(1);
		expect(rankings.find((r) => r.name === 'Bob').rank).toBe(2);
		expect(rankings.find((r) => r.name === 'Carol').rank).toBe(2);
		expect(rankings.find((r) => r.name === 'Dave').rank).toBe(4); // Not 3!
	});

	it('handles three-way tie', () => {
		// Alice, Bob, Carol all tied for first, Dave gets fourth
		db.prepare('INSERT INTO competitors (name) VALUES (?), (?), (?), (?)').run(
			'Alice',
			'Bob',
			'Carol',
			'Dave',
		);

		// Alice: 85%, Bob: 85%, Carol: 85%, Dave: 70%
		db.prepare(
			`INSERT INTO tournament_results 
			(competitor_id, tournament_id, knockdowns_earned) 
			VALUES (1, 1, 102), (2, 1, 102), (3, 1, 102), (4, 1, 84)`,
		).run();

		const rankings = computeRankings(db);

		expect(rankings).toHaveLength(4);
		expect(rankings.find((r) => r.name === 'Alice').rank).toBe(1);
		expect(rankings.find((r) => r.name === 'Bob').rank).toBe(1);
		expect(rankings.find((r) => r.name === 'Carol').rank).toBe(1);
		expect(rankings.find((r) => r.name === 'Dave').rank).toBe(4); // Skips ranks 2 and 3
	});

	it('handles multiple separate ties', () => {
		// Alice and Bob tied for first, Carol and Dave tied for third, Eve gets fifth
		db.prepare(
			'INSERT INTO competitors (name) VALUES (?), (?), (?), (?), (?)',
		).run('Alice', 'Bob', 'Carol', 'Dave', 'Eve');

		// Alice: 90%, Bob: 90%, Carol: 80%, Dave: 80%, Eve: 70%
		db.prepare(
			`INSERT INTO tournament_results 
			(competitor_id, tournament_id, knockdowns_earned) 
			VALUES (1, 1, 108), (2, 1, 108), (3, 1, 96), (4, 1, 96), (5, 1, 84)`,
		).run();

		const rankings = computeRankings(db);

		expect(rankings).toHaveLength(5);
		expect(rankings.find((r) => r.name === 'Alice').rank).toBe(1);
		expect(rankings.find((r) => r.name === 'Bob').rank).toBe(1);
		expect(rankings.find((r) => r.name === 'Carol').rank).toBe(3);
		expect(rankings.find((r) => r.name === 'Dave').rank).toBe(3);
		expect(rankings.find((r) => r.name === 'Eve').rank).toBe(5);
	});

	it('handles ties with very close but different total scores', () => {
		// Test floating point precision doesn't cause false ties
		db.prepare('INSERT INTO competitors (name) VALUES (?), (?)').run(
			'Alice',
			'Bob',
		);

		// Create results that will produce slightly different total scores
		// Alice: knockdowns=108/120=90%, distance=0, speed=0, woods=0 → total=22.5
		// Bob: knockdowns=107/120≈89.17%, distance=0, speed=0, woods=0 → total≈22.29
		db.prepare(
			`INSERT INTO tournament_results 
			(competitor_id, tournament_id, knockdowns_earned, distance_earned, speed_earned, woods_earned) 
			VALUES (1, 1, 108, 0, 0, 0), (2, 1, 107, 0, 0, 0)`,
		).run();

		const rankings = computeRankings(db);

		expect(rankings).toHaveLength(2);
		expect(rankings[0].name).toBe('Alice'); // Higher score
		expect(rankings[0].rank).toBe(1);
		expect(rankings[1].name).toBe('Bob');
		expect(rankings[1].rank).toBe(2);
		expect(rankings[0].total).toBeGreaterThan(rankings[1].total);
	});
});

describe('Rankings - Member Filtering', () => {
	let db;

	beforeEach(() => {
		db = new Database(':memory:');
		// Match production: is_member defaults to 0 here so we can be explicit per fixture.
		db.exec(`
      CREATE TABLE competitors (id INTEGER PRIMARY KEY, name TEXT, is_member INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE tournaments (
        id INTEGER PRIMARY KEY, name TEXT, date TEXT,
        total_points_knockdowns REAL DEFAULT 120,
        total_points_distance REAL DEFAULT 120,
        total_points_speed REAL DEFAULT 120,
        total_points_woods REAL DEFAULT 120,
        amateurs_ranked INTEGER NOT NULL DEFAULT 1,
        has_knockdowns INTEGER DEFAULT 1,
        has_distance INTEGER DEFAULT 1,
        has_speed INTEGER DEFAULT 1,
        has_woods INTEGER DEFAULT 1
      );
      CREATE TABLE tournament_results (
        competitor_id INTEGER, tournament_id INTEGER,
        knockdowns_earned REAL, distance_earned REAL,
        speed_earned REAL, woods_earned REAL,
        division TEXT CHECK(division IN ('pro', 'amateur', 'youth'))
      );
    `);
		db.prepare('INSERT INTO tournaments (name, date) VALUES (?, ?)').run(
			'Test',
			'2024-01-01',
		);
	});

	it('excludes non-members from rankings even when they have results', () => {
		db.prepare('INSERT INTO competitors (name, is_member) VALUES (?, 1)').run(
			'Member Alice',
		);
		db.prepare('INSERT INTO competitors (name, is_member) VALUES (?, 0)').run(
			'Non-Member Bob',
		);
		db.prepare(
			'INSERT INTO tournament_results (competitor_id, tournament_id, knockdowns_earned, distance_earned, speed_earned, woods_earned) VALUES (1, 1, 100, 100, 100, 100), (2, 1, 120, 120, 120, 120)',
		).run();

		const rankings = computeRankings(db);

		expect(rankings).toHaveLength(1);
		expect(rankings[0].name).toBe('Member Alice');
	});

	it('returns empty rankings when there are no members', () => {
		db.prepare(
			'INSERT INTO competitors (name, is_member) VALUES (?, 0), (?, 0)',
		).run('Bob', 'Carol');
		db.prepare(
			'INSERT INTO tournament_results (competitor_id, tournament_id, knockdowns_earned, distance_earned, speed_earned, woods_earned) VALUES (1, 1, 100, 100, 100, 100), (2, 1, 90, 90, 90, 90)',
		).run();

		expect(computeRankings(db)).toHaveLength(0);
	});

	it('flipping a competitor to member adds them to rankings retroactively', () => {
		db.prepare('INSERT INTO competitors (name, is_member) VALUES (?, 1)').run(
			'Alice',
		);
		db.prepare('INSERT INTO competitors (name, is_member) VALUES (?, 0)').run(
			'Bob',
		);
		db.prepare(
			'INSERT INTO tournament_results (competitor_id, tournament_id, knockdowns_earned, distance_earned, speed_earned, woods_earned) VALUES (1, 1, 60, 60, 60, 60), (2, 1, 120, 120, 120, 120)',
		).run();

		// Bob is excluded
		expect(computeRankings(db)).toHaveLength(1);

		// Flip Bob to member; existing results count immediately
		db.prepare('UPDATE competitors SET is_member = 1 WHERE name = ?').run(
			'Bob',
		);

		const after = computeRankings(db);
		expect(after).toHaveLength(2);
		// Bob's higher score should put him at rank 1
		expect(after[0].name).toBe('Bob');
		expect(after[0].rank).toBe(1);
		expect(after[1].name).toBe('Alice');
		expect(after[1].rank).toBe(2);
	});

	it('excludes members with zero tournament_results rows from rankings', () => {
		// Alice competed; Bob exists as a member but has never competed.
		db.prepare('INSERT INTO competitors (name, is_member) VALUES (?, 1)').run(
			'Alice',
		);
		db.prepare('INSERT INTO competitors (name, is_member) VALUES (?, 1)').run(
			'Bob',
		);
		db.prepare(
			'INSERT INTO tournament_results (competitor_id, tournament_id, knockdowns_earned, distance_earned, speed_earned, woods_earned) VALUES (1, 1, 100, 100, 100, 100)',
		).run();

		const rankings = computeRankings(db);

		expect(rankings).toHaveLength(1);
		expect(rankings[0].name).toBe('Alice');
		expect(rankings[0].rank).toBe(1);
	});
});

describe('Rankings - Amateur exclusion (pro/am divisions)', () => {
	let db;

	// Inserts one knockdowns-only result. Other events are null (not held),
	// so the knockdowns average is the only thing that moves.
	const addResult = (competitorId, tournamentId, earned, division) =>
		db
			.prepare(
				`INSERT INTO tournament_results
				 (competitor_id, tournament_id, knockdowns_earned, division)
				 VALUES (?, ?, ?, ?)`,
			)
			.run(competitorId, tournamentId, earned, division);

	beforeEach(() => {
		db = new Database(':memory:');
		db.exec(`
      CREATE TABLE competitors (id INTEGER PRIMARY KEY, name TEXT, is_member INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE tournaments (
        id INTEGER PRIMARY KEY, name TEXT, date TEXT,
        total_points_knockdowns REAL DEFAULT 100,
        total_points_distance REAL DEFAULT 100,
        total_points_speed REAL DEFAULT 100,
        total_points_woods REAL DEFAULT 100,
        amateurs_ranked INTEGER NOT NULL DEFAULT 1,
        has_knockdowns INTEGER DEFAULT 1,
        has_distance INTEGER DEFAULT 1,
        has_speed INTEGER DEFAULT 1,
        has_woods INTEGER DEFAULT 1
      );
      CREATE TABLE tournament_results (
        competitor_id INTEGER, tournament_id INTEGER,
        knockdowns_earned REAL, distance_earned REAL,
        speed_earned REAL, woods_earned REAL,
        division TEXT CHECK(division IN ('pro', 'amateur', 'youth'))
      );
    `);
		db.prepare('INSERT INTO competitors (name) VALUES (?)').run('Alice');
		db.prepare('INSERT INTO competitors (name) VALUES (?)').run('Bob');
		// Tournament 1 ranks amateurs; tournament 2 doesn't.
		db.prepare(
			'INSERT INTO tournaments (name, date, amateurs_ranked) VALUES (?, ?, 1)',
		).run('Open Rules', '2024-01-01');
		db.prepare(
			'INSERT INTO tournaments (name, date, amateurs_ranked) VALUES (?, ?, 0)',
		).run('Split Rules', '2024-02-01');
	});

	it('excludes an amateur result from a tournament that does not rank amateurs', () => {
		addResult(1, 1, 80, 'amateur'); // counts: 80%
		addResult(1, 2, 20, 'amateur'); // excluded

		const scores = computeCompetitorScores(1, db);

		// Excluded entirely, not averaged in as 20% or as 0.
		expect(scores.knockdowns).toBeCloseTo(80, 5);
		expect(scores.total).toBeCloseTo(80 / 4, 5);
	});

	it('counts an amateur result from a tournament that ranks amateurs', () => {
		addResult(1, 1, 80, 'amateur');
		const scores = computeCompetitorScores(1, db);
		expect(scores.knockdowns).toBeCloseTo(80, 5);
	});

	it('counts a pro result from a tournament that does not rank amateurs', () => {
		addResult(1, 1, 80, 'pro');
		addResult(1, 2, 40, 'pro');
		const scores = computeCompetitorScores(1, db);
		expect(scores.knockdowns).toBeCloseTo(60, 5);
	});

	it('counts a result with no division (tournament had no divisions)', () => {
		addResult(1, 1, 80, null);
		addResult(1, 2, 40, null);
		const scores = computeCompetitorScores(1, db);
		expect(scores.knockdowns).toBeCloseTo(60, 5);
	});

	it('follows a competitor who changes division between tournaments', () => {
		addResult(1, 1, 50, 'amateur'); // counts (tournament ranks amateurs)
		addResult(1, 2, 90, 'pro'); // counts (pro)
		const scores = computeCompetitorScores(1, db);
		expect(scores.knockdowns).toBeCloseTo(70, 5);
	});

	it('never counts a youth result, even at a tournament that ranks amateurs', () => {
		addResult(1, 1, 90, 'pro'); // counts: 90%
		addResult(1, 2, 10, 'youth'); // excluded
		db.prepare(
			'INSERT INTO tournaments (name, date, amateurs_ranked) VALUES (?, ?, 1)',
		).run('Open Rules 2', '2024-03-01');
		addResult(2, 3, 100, 'youth'); // excluded although amateurs_ranked = 1

		expect(computeCompetitorScores(1, db).knockdowns).toBeCloseTo(90, 5);
		expect(computeCompetitorScores(2, db).knockdowns).toBeNull();
		expect(computeRankings(db).map((r) => r.name)).toEqual(['Alice']);
	});

	it('leaves a competitor off the leaderboard when all their results are excluded', () => {
		addResult(1, 1, 80, 'pro'); // Alice: counted
		addResult(2, 2, 99, 'amateur'); // Bob: only result is excluded

		const rankings = computeRankings(db);

		expect(rankings.map((r) => r.name)).toEqual(['Alice']);
	});

	it('does not let an excluded high score outrank a counted one', () => {
		addResult(1, 1, 60, 'pro');
		addResult(2, 1, 50, 'amateur');
		addResult(2, 2, 100, 'amateur'); // would lift Bob to 75% if counted

		const rankings = computeRankings(db);

		expect(rankings[0].name).toBe('Alice');
		expect(rankings[1].name).toBe('Bob');
		expect(rankings[1].knockdowns).toBeCloseTo(50, 5);
	});

	it('marks excluded rows in competitor history', () => {
		addResult(1, 1, 80, 'amateur');
		addResult(1, 2, 20, 'amateur');

		const history = getCompetitorHistory(1, db);

		expect(
			history.map((h) => [h.tournament_name, h.division, h.counted]),
		).toEqual([
			['Open Rules', 'amateur', true],
			['Split Rules', 'amateur', false],
		]);
	});

	describe('isResultCounted', () => {
		it.each([
			['amateur', 0, false],
			['amateur', 1, true],
			['pro', 0, true],
			['pro', 1, true],
			[null, 0, true],
			[null, 1, true],
			['youth', 0, false],
			['youth', 1, false],
		])('division=%s, amateurs_ranked=%s → %s', (division, ranked, expected) => {
			expect(isResultCounted(division, ranked)).toBe(expected);
		});
	});
});
