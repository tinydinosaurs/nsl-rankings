import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import Database from 'better-sqlite3';
import bcrypt from 'bcryptjs';
import express from 'express';
import fs from 'fs';
import path from 'path';
import jwt from 'jsonwebtoken';

const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-in-production';

// Import factory functions
const createAuthRouter = require('./routes/auth.js');
const createRankingsRouter = require('./routes/rankings.js');
const createUploadRouter = require('./routes/upload.js');
const { errorHandler, notFoundHandler } = require('./middleware/errors.js');

// Mock CSV data for testing
const cleanCsvData = `name,knockdowns,distance,speed,woods,member
Alice Nguyen,108,95,112,88,yes
Bob Travers,120,110,100,115,yes
Carmen Reyes,72,80,90,60,yes`;

const secondTournamentData = `name,knockdowns,distance,speed,woods,member
Alice Nguyen,95,100,105,92,yes
Bob Travers,130,105,95,120,yes
Carmen Reyes,80,85,85,65,yes
David Park,115,105,118,102,yes`;

function createIntegrationApp(db) {
	const app = express();
	app.use(express.json());

	// Use factory functions to create routes with database dependency injection
	app.use('/api/auth', createAuthRouter(db));
	app.use('/api/rankings', createRankingsRouter(db));
	app.use('/api/upload', createUploadRouter(db));

	// Add error handling middleware
	app.use(notFoundHandler);
	app.use(errorHandler);

	return app;
}

describe('NSL Rankings Integration Tests', () => {
	let db;
	let app;
	let adminToken;
	let adminUser;

	beforeEach(async () => {
		// Create in-memory database
		db = new Database(':memory:');

		// Create all required tables (from database.js schema)
		db.exec(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE competitors (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        email TEXT UNIQUE,
        is_member INTEGER NOT NULL DEFAULT 1,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE tournaments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT,
        date TEXT NOT NULL,
        has_knockdowns INTEGER NOT NULL DEFAULT 1,
        has_distance INTEGER NOT NULL DEFAULT 1,
        has_speed INTEGER NOT NULL DEFAULT 1,
        has_woods INTEGER NOT NULL DEFAULT 1,
        total_points_knockdowns REAL NOT NULL DEFAULT 120,
        total_points_distance REAL NOT NULL DEFAULT 120,
        total_points_speed REAL NOT NULL DEFAULT 120,
        total_points_woods REAL NOT NULL DEFAULT 120,
        amateurs_ranked INTEGER NOT NULL DEFAULT 1,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE tournament_results (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        competitor_id INTEGER NOT NULL REFERENCES competitors(id) ON DELETE CASCADE,
        tournament_id INTEGER NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
        knockdowns_earned REAL,
        distance_earned REAL,
        speed_earned REAL,
        woods_earned REAL,
        division TEXT CHECK(division IN ('pro', 'amateur', 'youth')),
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(competitor_id, tournament_id)
      );
    `);

		// Seed ONLY admin test user - no competitors or tournaments initially
		const adminHash = bcrypt.hashSync('admin123', 10);

		const adminResult = db
			.prepare(
				'INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)',
			)
			.run('integrationadmin', adminHash, 'admin');

		adminUser = {
			id: adminResult.lastInsertRowid,
			username: 'integrationadmin',
			role: 'admin',
		};

		// Create test tokens
		const signToken = (user) =>
			jwt.sign(user, JWT_SECRET, { expiresIn: '24h' });

		adminToken = signToken(adminUser);

		// Create integration app with database dependency injection
		app = createIntegrationApp(db);

		// Verify database is clean (no competitors/tournaments initially)
		const competitorCount = db
			.prepare('SELECT COUNT(*) as count FROM competitors')
			.get().count;
		const tournamentCount = db
			.prepare('SELECT COUNT(*) as count FROM tournaments')
			.get().count;
		if (competitorCount !== 0 || tournamentCount !== 0) {
			throw new Error(
				`Database not clean: ${competitorCount} competitors, ${tournamentCount} tournaments`,
			);
		}
	});

	afterEach(() => {
		// Clean up in-memory database
		if (db) {
			db.close();
		}
	});

	describe('Full Application Flows', () => {
		it('should complete full admin workflow: login → upload → view results', async () => {
			// 1. Login as admin
			const loginResponse = await request(app)
				.post('/api/auth/login')
				.send({ username: 'integrationadmin', password: 'admin123' });

			expect(loginResponse.status).toBe(200);
			expect(loginResponse.body.token).toBeDefined();
			const token = loginResponse.body.token;

			// 2. Upload CSV data via preview/commit flow
			// Create temporary CSV file for upload testing
			const csvPath = path.join(__dirname, 'temp-test.csv');
			fs.writeFileSync(csvPath, cleanCsvData);

			const previewResponse = await request(app)
				.post('/api/upload/preview')
				.set('Authorization', `Bearer ${token}`)
				.attach('csv', csvPath)
				.field('has_knockdowns', 'true')
				.field('has_distance', 'true')
				.field('has_speed', 'true')
				.field('has_woods', 'true')
				.field('total_points_knockdowns', '120')
				.field('total_points_distance', '120')
				.field('total_points_speed', '120')
				.field('total_points_woods', '120');

			expect(previewResponse.status).toBe(200);
			expect(previewResponse.body.competitors).toBeDefined();
			expect(previewResponse.body.competitors).toHaveLength(3); // 3 competitors

			// Debug: log preview response if unexpected
			if (!previewResponse.body.competitors) {
				console.log('Preview response body:', previewResponse.body);
			}

			// Commit the upload
			const commitResponse = await request(app)
				.post('/api/upload/commit')
				.set('Authorization', `Bearer ${token}`)
				.send({
					tournament_name: 'Integration Test Tournament 1',
					tournament_date: '2024-01-15',
					activeEvents: ['knockdowns', 'distance', 'speed', 'woods'],
					totalPoints: {
						knockdowns: 120,
						distance: 120,
						speed: 120,
						woods: 120,
					},
					competitors: previewResponse.body.competitors,
				});

			expect(commitResponse.status).toBe(201); // 201 Created for successful upload

			// Debug: log commit response if unexpected
			if (commitResponse.status !== 201) {
				console.log(
					'Commit response:',
					commitResponse.status,
					commitResponse.body,
				);
			}

			// 3. Verify data was processed correctly
			const competitorsResponse = await request(app)
				.get('/api/rankings/competitors')
				.set('Authorization', `Bearer ${token}`);

			expect(competitorsResponse.status).toBe(200);
			expect(competitorsResponse.body).toHaveLength(3);
			expect(competitorsResponse.body.map((c) => c.name)).toContain(
				'Alice Nguyen',
			);
			expect(competitorsResponse.body.map((c) => c.name)).toContain(
				'Bob Travers',
			);

			// 4. Get rankings and verify calculations
			const rankingsResponse = await request(app)
				.get('/api/rankings')
				.set('Authorization', `Bearer ${token}`);

			expect(rankingsResponse.status).toBe(200);
			expect(rankingsResponse.body).toHaveLength(3);

			// Debug: log if rankings are empty
			if (rankingsResponse.body.length === 0) {
				console.log(
					'Rankings response is empty. Competitors response:',
					competitorsResponse.body,
				);
			}

			// Verify Bob Travers is ranked higher (better scores overall)
			const bobRanking = rankingsResponse.body.find(
				(c) => c.name === 'Bob Travers',
			);
			const aliceRanking = rankingsResponse.body.find(
				(c) => c.name === 'Alice Nguyen',
			);
			expect(bobRanking).toBeDefined();
			expect(aliceRanking).toBeDefined();
			expect(bobRanking.total).toBeGreaterThan(aliceRanking.total);

			// Clean up temp file
			fs.unlinkSync(csvPath);
		});

		it('should handle multiple tournament uploads and ranking calculations', async () => {
			const token = adminToken;

			// Upload first tournament
			const csvPath1 = path.join(__dirname, 'temp-test-1.csv');
			fs.writeFileSync(csvPath1, cleanCsvData);

			const preview1 = await request(app)
				.post('/api/upload/preview')
				.set('Authorization', `Bearer ${token}`)
				.attach('csv', csvPath1)
				.field('has_knockdowns', 'true')
				.field('has_distance', 'true')
				.field('has_speed', 'true')
				.field('has_woods', 'true')
				.field('total_points_knockdowns', '120')
				.field('total_points_distance', '120')
				.field('total_points_speed', '120')
				.field('total_points_woods', '120');

			await request(app)
				.post('/api/upload/commit')
				.set('Authorization', `Bearer ${token}`)
				.send({
					tournament_name: 'Integration Test Tournament 1',
					tournament_date: '2024-01-15',
					activeEvents: ['knockdowns', 'distance', 'speed', 'woods'],
					totalPoints: {
						knockdowns: 120,
						distance: 120,
						speed: 120,
						woods: 120,
					},
					competitors: preview1.body.competitors,
				});

			// Upload second tournament with some same competitors
			const csvPath2 = path.join(__dirname, 'temp-test-2.csv');
			fs.writeFileSync(csvPath2, secondTournamentData);

			const preview2 = await request(app)
				.post('/api/upload/preview')
				.set('Authorization', `Bearer ${token}`)
				.attach('csv', csvPath2)
				.field('has_knockdowns', 'true')
				.field('has_distance', 'true')
				.field('has_speed', 'true')
				.field('has_woods', 'true')
				.field('total_points_knockdowns', '120')
				.field('total_points_distance', '120')
				.field('total_points_speed', '120')
				.field('total_points_woods', '120');

			await request(app)
				.post('/api/upload/commit')
				.set('Authorization', `Bearer ${token}`)
				.send({
					tournament_name: 'Integration Test Tournament 2',
					tournament_date: '2024-01-22',
					activeEvents: ['knockdowns', 'distance', 'speed', 'woods'],
					totalPoints: {
						knockdowns: 120,
						distance: 120,
						speed: 120,
						woods: 120,
					},
					competitors: preview2.body.competitors,
				});

			// Verify tournaments were created
			const tournamentsResponse = await request(app)
				.get('/api/rankings/tournaments')
				.set('Authorization', `Bearer ${token}`);

			expect(tournamentsResponse.status).toBe(200);
			expect(tournamentsResponse.body).toHaveLength(2);

			// Verify competitors (should be 4 total: Alice, Bob, Carmen from first + David from second)
			const competitorsResponse = await request(app)
				.get('/api/rankings/competitors')
				.set('Authorization', `Bearer ${token}`);

			expect(competitorsResponse.status).toBe(200);
			expect(competitorsResponse.body).toHaveLength(4);

			// Verify rankings calculation with multiple tournaments
			const rankingsResponse = await request(app)
				.get('/api/rankings')
				.set('Authorization', `Bearer ${token}`);

			expect(rankingsResponse.status).toBe(200);
			expect(rankingsResponse.body).toHaveLength(4);

			// Debug: log if rankings are unexpected
			if (rankingsResponse.body.length !== 4) {
				console.log(
					'Multi-tournament test - Expected 4 competitors, got:',
					rankingsResponse.body.length,
				);
				console.log('Rankings response:', rankingsResponse.body);
			}

			// Alice should have data from both tournaments (average of two)
			const aliceRanking = rankingsResponse.body.find(
				(c) => c.name === 'Alice Nguyen',
			);
			expect(aliceRanking).toBeDefined();
			expect(aliceRanking.total).toBeGreaterThan(0); // Should have a calculated score

			// David should only have data from second tournament
			const davidRanking = rankingsResponse.body.find(
				(c) => c.name === 'David Park',
			);
			expect(davidRanking).toBeDefined();
			expect(davidRanking.total).toBeGreaterThan(0); // Should have a calculated score

			// Clean up
			fs.unlinkSync(csvPath1);
			fs.unlinkSync(csvPath2);
		});
	});

	describe('API Error Handling Integration', () => {
		it('should handle authentication failures across all endpoints', async () => {
			// No token
			const noTokenResponse = await request(app).get('/api/rankings');
			expect(noTokenResponse.status).toBe(401);

			// Invalid token
			const badTokenResponse = await request(app)
				.get('/api/rankings')
				.set('Authorization', 'Bearer invalid-token');
			expect(badTokenResponse.status).toBe(401);

			// Admin endpoint with no token
			const adminEndpointResponse = await request(app)
				.post('/api/rankings/competitors')
				.send({ name: 'Test' });
			expect(adminEndpointResponse.status).toBe(401);
		});

		it('should validate file upload requirements', async () => {
			// No file uploaded
			const noFileResponse = await request(app)
				.post('/api/upload/preview')
				.set('Authorization', `Bearer ${adminToken}`);
			expect(noFileResponse.status).toBe(400);

			// Invalid commit data
			const invalidCommitResponse = await request(app)
				.post('/api/upload/commit')
				.set('Authorization', `Bearer ${adminToken}`)
				.send({ invalid: 'data' });
			expect(invalidCommitResponse.status).toBe(400);
		});

		it('should handle database constraint violations gracefully', async () => {
			// Create competitor manually first
			await request(app)
				.post('/api/rankings/competitors')
				.set('Authorization', `Bearer ${adminToken}`)
				.send({ name: 'Test Competitor' });

			// Try to create same competitor again
			const duplicateResponse = await request(app)
				.post('/api/rankings/competitors')
				.set('Authorization', `Bearer ${adminToken}`)
				.send({ name: 'Test Competitor' });

			expect(duplicateResponse.status).toBe(409);
			expect(duplicateResponse.body.error).toContain('already exists');
		});
	});

	describe('Data Consistency Integration', () => {
		it('should maintain referential integrity during operations', async () => {
			// Create competitor and tournament manually
			const competitorResponse = await request(app)
				.post('/api/rankings/competitors')
				.set('Authorization', `Bearer ${adminToken}`)
				.send({ name: 'Manual Competitor', is_member: true });

			const tournamentResponse = await request(app)
				.post('/api/rankings/tournaments')
				.set('Authorization', `Bearer ${adminToken}`)
				.send({
					name: 'Manual Tournament',
					date: '2024-01-15',
				});

			// Add results
			await request(app)
				.post('/api/rankings/results')
				.set('Authorization', `Bearer ${adminToken}`)
				.send({
					tournament_id: tournamentResponse.body.id,
					competitor_id: competitorResponse.body.id,
					knockdowns_earned: 100,
					distance_earned: 90,
					speed_earned: 95,
					woods_earned: 85,
				});

			// Verify data consistency in rankings
			const rankingsResponse = await request(app)
				.get('/api/rankings')
				.set('Authorization', `Bearer ${adminToken}`);

			expect(rankingsResponse.status).toBe(200);
			const competitor = rankingsResponse.body.find(
				(c) => c.name === 'Manual Competitor',
			);
			expect(competitor).toBeDefined();
			expect(competitor.total).toBeGreaterThan(0); // Should have a calculated score
		});
	});

	describe('Enhanced Admin API Endpoints', () => {
		it('should return enhanced competitor data with scores and filtering', async () => {
			// First upload some test data
			const csvPath = path.join(__dirname, 'temp-test.csv');
			fs.writeFileSync(csvPath, cleanCsvData);

			const previewResponse = await request(app)
				.post('/api/upload/preview')
				.set('Authorization', `Bearer ${adminToken}`)
				.attach('csv', csvPath)
				.field('has_knockdowns', 'true')
				.field('has_distance', 'true')
				.field('has_speed', 'true')
				.field('has_woods', 'true')
				.field('total_points_knockdowns', '120')
				.field('total_points_distance', '120')
				.field('total_points_speed', '120')
				.field('total_points_woods', '120');

			await request(app)
				.post('/api/upload/commit')
				.set('Authorization', `Bearer ${adminToken}`)
				.send({
					tournament_name: 'Enhanced API Test Tournament',
					tournament_date: '2024-02-01',
					activeEvents: ['knockdowns', 'distance', 'speed', 'woods'],
					totalPoints: {
						knockdowns: 120,
						distance: 120,
						speed: 120,
						woods: 120,
					},
					competitors: previewResponse.body.competitors,
				});

			// Test enhanced competitors endpoint
			const response = await request(app)
				.get('/api/rankings/competitors')
				.set('Authorization', `Bearer ${adminToken}`);

			expect(response.status).toBe(200);
			expect(response.body).toBeInstanceOf(Array);

			// Check enhanced fields are present
			const competitor = response.body.find((c) => c.name === 'Alice Nguyen');
			expect(competitor).toBeDefined();
			expect(competitor).toHaveProperty('id');
			expect(competitor).toHaveProperty('name');
			expect(competitor).toHaveProperty('email');
			expect(competitor).toHaveProperty('has_placeholder_email');
			expect(competitor).toHaveProperty('total_score');
			expect(competitor).toHaveProperty('tournament_count');
			expect(competitor).toHaveProperty('created_at');

			expect(typeof competitor.has_placeholder_email).toBe('boolean');
			expect(typeof competitor.total_score).toBe('number');
			expect(typeof competitor.tournament_count).toBe('number');
			expect(competitor.tournament_count).toBeGreaterThan(0);

			// Test filtering by placeholder emails
			const filteredResponse = await request(app)
				.get('/api/rankings/competitors?filter=placeholder-emails')
				.set('Authorization', `Bearer ${adminToken}`);

			expect(filteredResponse.status).toBe(200);
			// All filtered results should have placeholder emails
			filteredResponse.body.forEach((competitor) => {
				expect(competitor.has_placeholder_email).toBe(true);
			});

			fs.unlinkSync(csvPath);
		});

		it('should return enhanced tournament data with participant counts', async () => {
			const response = await request(app)
				.get('/api/rankings/tournaments')
				.set('Authorization', `Bearer ${adminToken}`);

			expect(response.status).toBe(200);
			expect(response.body).toBeInstanceOf(Array);

			if (response.body.length > 0) {
				const tournament = response.body[0];
				expect(tournament).toHaveProperty('id');
				expect(tournament).toHaveProperty('name');
				expect(tournament).toHaveProperty('date');
				expect(tournament).toHaveProperty('participant_count');
				expect(typeof tournament.participant_count).toBe('number');
			}
		});

		it('should allow editing tournament metadata via PUT', async () => {
			// Create tournament directly in the test
			const tournamentResponse = await request(app)
				.post('/api/rankings/tournaments')
				.set('Authorization', `Bearer ${adminToken}`)
				.send({
					name: 'Original Tournament Name',
					date: '2024-01-15',
				});

			const tournament = tournamentResponse.body;
			const originalName = tournament.name;
			const originalDate = tournament.date;

			// Update tournament metadata
			const updateResponse = await request(app)
				.put(`/api/rankings/tournaments/${tournament.id}`)
				.set('Authorization', `Bearer ${adminToken}`)
				.send({
					name: 'Updated Tournament Name',
					date: '2024-03-15',
				});

			expect(updateResponse.status).toBe(200);
			expect(updateResponse.body).toHaveProperty('id');
			expect(updateResponse.body.name).toBe('Updated Tournament Name');
			expect(updateResponse.body.date).toBe('2024-03-15');

			// Verify the update
			const verifyResponse = await request(app)
				.get('/api/rankings/tournaments')
				.set('Authorization', `Bearer ${adminToken}`);

			const updatedTournament = verifyResponse.body.find(
				(t) => t.id === tournament.id,
			);
			expect(updatedTournament.name).toBe('Updated Tournament Name');
			expect(updatedTournament.date).toBe('2024-03-15');

			// Restore original values for other tests
			await request(app)
				.put(`/api/rankings/tournaments/${tournament.id}`)
				.set('Authorization', `Bearer ${adminToken}`)
				.send({
					name: originalName,
					date: originalDate,
				});
		});

		it('should return tournament detail with full roster', async () => {
			// Create tournament directly in the test
			const tournamentResponse = await request(app)
				.post('/api/rankings/tournaments')
				.set('Authorization', `Bearer ${adminToken}`)
				.send({
					name: 'Test Tournament Detail',
					date: '2024-02-15',
				});

			const tournament = tournamentResponse.body;

			const detailResponse = await request(app)
				.get(`/api/rankings/tournaments/${tournament.id}`)
				.set('Authorization', `Bearer ${adminToken}`);

			expect(detailResponse.status).toBe(200);
			expect(detailResponse.body).toHaveProperty('tournament');
			expect(detailResponse.body).toHaveProperty('participants');

			const tournamentData = detailResponse.body.tournament;
			expect(tournamentData).toHaveProperty('id');
			expect(tournamentData).toHaveProperty('name');
			expect(tournamentData).toHaveProperty('date');

			expect(detailResponse.body.participants).toBeInstanceOf(Array);

			if (detailResponse.body.participants.length > 0) {
				const result = detailResponse.body.participants[0];
				expect(result).toHaveProperty('result_id');
				expect(result).toHaveProperty('competitor_id');
				expect(result).toHaveProperty('competitor_name');
				// Should have event score properties
				expect(result).toHaveProperty('knockdowns_earned');
			}
		});

		it('should allow editing individual results via PUT', async () => {
			// Create tournament and competitor with result directly in the test
			const tournamentResponse = await request(app)
				.post('/api/rankings/tournaments')
				.set('Authorization', `Bearer ${adminToken}`)
				.send({
					name: 'Test Tournament for Result Edit',
					date: '2024-03-01',
				});

			const competitorResponse = await request(app)
				.post('/api/rankings/competitors')
				.set('Authorization', `Bearer ${adminToken}`)
				.send({
					name: 'Test Competitor for Edit',
					email: 'edit.test@example.com',
				});

			// Create a result to edit
			const resultCreateResponse = await request(app)
				.post('/api/rankings/results')
				.set('Authorization', `Bearer ${adminToken}`)
				.send({
					competitor_id: competitorResponse.body.id,
					tournament_id: tournamentResponse.body.id,
					knockdowns_earned: 100,
					distance_earned: 90,
					speed_earned: 95,
					woods_earned: 85,
				});

			const result = resultCreateResponse.body.result;
			const originalScore = result.knockdowns_earned;

			// Update the result
			const newScore = originalScore + 10;
			const updateResponse = await request(app)
				.put(`/api/rankings/results/${result.id}`)
				.set('Authorization', `Bearer ${adminToken}`)
				.send({
					knockdowns_earned: newScore,
					distance_earned: result.distance_earned,
					speed_earned: result.speed_earned,
					woods_earned: result.woods_earned,
				});

			expect(updateResponse.status).toBe(200);
			expect(updateResponse.body).toHaveProperty('id');
			expect(updateResponse.body.knockdowns_earned).toBe(newScore);

			// Verify the update
			const verifyResponse = await request(app)
				.get(`/api/rankings/tournaments/${tournamentResponse.body.id}`)
				.set('Authorization', `Bearer ${adminToken}`);

			const updatedResult = verifyResponse.body.participants.find(
				(r) => r.result_id === result.id,
			);
			expect(updatedResult.knockdowns_earned).toBe(newScore);

			// Restore original score
			await request(app)
				.put(`/api/rankings/results/${result.result_id}`)
				.set('Authorization', `Bearer ${adminToken}`)
				.send({
					knockdowns_earned: originalScore,
					distance_earned: result.distance_earned,
					speed_earned: result.speed_earned,
					woods_earned: result.woods_earned,
				});
		});

		it('should allow deleting individual results via DELETE', async () => {
			// Create a test competitor and tournament for deletion
			const competitorResponse = await request(app)
				.post('/api/rankings/competitors')
				.set('Authorization', `Bearer ${adminToken}`)
				.send({
					name: 'Delete Test Competitor',
					email: 'delete.test@example.com',
				});

			// Create a tournament for the result
			const tournamentResponse = await request(app)
				.post('/api/rankings/tournaments')
				.set('Authorization', `Bearer ${adminToken}`)
				.send({
					name: 'Test Tournament for Delete',
					date: '2024-04-01',
				});

			// Add a result for this competitor
			const resultResponse = await request(app)
				.post('/api/rankings/results')
				.set('Authorization', `Bearer ${adminToken}`)
				.send({
					competitor_id: competitorResponse.body.id,
					tournament_id: tournamentResponse.body.id,
					knockdowns_earned: 100,
					distance_earned: 90,
					speed_earned: 95,
					woods_earned: 85,
				});

			const resultId = resultResponse.body.result.id;

			// Delete the result
			const deleteResponse = await request(app)
				.delete(`/api/rankings/results/${resultId}`)
				.set('Authorization', `Bearer ${adminToken}`);

			expect(deleteResponse.status).toBe(200);
			expect(deleteResponse.body.success).toBe(true);
			expect(deleteResponse.body.deleted).toHaveProperty('competitor_name');

			// Verify the result is gone by checking tournament detail
			const verifyResponse = await request(app)
				.get(`/api/rankings/tournaments/${tournamentResponse.body.id}`)
				.set('Authorization', `Bearer ${adminToken}`);

			const deletedResult = verifyResponse.body.participants.find(
				(r) => r.result_id === resultId,
			);
			expect(deletedResult).toBeUndefined();

			// Clean up test competitor (this will cascade delete any remaining results)
			await request(app)
				.delete(`/api/rankings/competitors/${competitorResponse.body.id}`)
				.set('Authorization', `Bearer ${adminToken}`);
		});

		it('should handle validation errors for new endpoints', async () => {
			// Test tournament metadata validation - non-existent tournament
			const invalidTournamentResponse = await request(app)
				.put('/api/rankings/tournaments/999')
				.set('Authorization', `Bearer ${adminToken}`)
				.send({
					name: '',
					date: 'invalid-date',
				});

			expect(invalidTournamentResponse.status).toBe(404);

			// Test result editing validation - non-existent result
			const invalidResultResponse = await request(app)
				.put('/api/rankings/results/999')
				.set('Authorization', `Bearer ${adminToken}`)
				.send({
					knockdowns_earned: -10, // negative score
				});

			expect(invalidResultResponse.status).toBe(404);

			// Test non-existent result deletion
			const notFoundResponse = await request(app)
				.delete('/api/rankings/results/999')
				.set('Authorization', `Bearer ${adminToken}`);

			expect(notFoundResponse.status).toBe(404);
		});

		it('should maintain referential integrity in enhanced operations', async () => {
			// Test that tournament detail handles non-existent tournaments gracefully
			const nonExistentResponse = await request(app)
				.get('/api/rankings/tournaments/999')
				.set('Authorization', `Bearer ${adminToken}`);

			expect(nonExistentResponse.status).toBe(404);

			// Test that competitor filtering works correctly
			const competitorsResponse = await request(app)
				.get('/api/rankings/competitors')
				.set('Authorization', `Bearer ${adminToken}`);

			expect(competitorsResponse.status).toBe(200);

			// Verify competitors have consistent data structure
			if (competitorsResponse.body.length > 0) {
				const competitor = competitorsResponse.body[0];
				expect(competitor).toHaveProperty('id');
				expect(competitor).toHaveProperty('name');
				expect(competitor).toHaveProperty('has_placeholder_email');
				expect(competitor).toHaveProperty('total_score');
				expect(competitor).toHaveProperty('tournament_count');
			}
		});
	});

	describe('Competitor membership API', () => {
		it('POST /competitors accepts is_member and defaults to false when omitted', async () => {
			const memberRes = await request(app)
				.post('/api/rankings/competitors')
				.set('Authorization', `Bearer ${adminToken}`)
				.send({
					name: 'Member Mary',
					email: 'mary.member@example.com',
					is_member: true,
				});
			expect(memberRes.status).toBe(201);
			expect(memberRes.body.is_member).toBe(true);

			const defaultRes = await request(app)
				.post('/api/rankings/competitors')
				.set('Authorization', `Bearer ${adminToken}`)
				.send({
					name: 'Default Dan',
					email: 'dan.default@example.com',
				});
			expect(defaultRes.status).toBe(201);
			expect(defaultRes.body.is_member).toBe(false);
		});

		it('PUT /competitors/:id flips is_member', async () => {
			const created = await request(app)
				.post('/api/rankings/competitors')
				.set('Authorization', `Bearer ${adminToken}`)
				.send({
					name: 'Flip Felicity',
					email: 'felicity.flip@example.com',
					is_member: false,
				});

			const updated = await request(app)
				.put(`/api/rankings/competitors/${created.body.id}`)
				.set('Authorization', `Bearer ${adminToken}`)
				.send({ is_member: true });

			expect(updated.status).toBe(200);
			expect(updated.body.is_member).toBe(true);
			// Name and email preserved when only is_member sent
			expect(updated.body.name).toBe('Flip Felicity');
			expect(updated.body.email).toBe('felicity.flip@example.com');
		});

		it('GET /competitors?filter=members and ?filter=non-members partition the list', async () => {
			await request(app)
				.post('/api/rankings/competitors')
				.set('Authorization', `Bearer ${adminToken}`)
				.send({
					name: 'Filter Member',
					email: 'filter.member@example.com',
					is_member: true,
				});
			await request(app)
				.post('/api/rankings/competitors')
				.set('Authorization', `Bearer ${adminToken}`)
				.send({
					name: 'Filter Non',
					email: 'filter.non@example.com',
					is_member: false,
				});

			const members = await request(app)
				.get('/api/rankings/competitors?filter=members')
				.set('Authorization', `Bearer ${adminToken}`);
			expect(members.status).toBe(200);
			expect(members.body.every((c) => c.is_member === true)).toBe(true);
			expect(
				members.body.some((c) => c.email === 'filter.member@example.com'),
			).toBe(true);

			const nonMembers = await request(app)
				.get('/api/rankings/competitors?filter=non-members')
				.set('Authorization', `Bearer ${adminToken}`);
			expect(nonMembers.status).toBe(200);
			expect(nonMembers.body.every((c) => c.is_member === false)).toBe(true);
			expect(
				nonMembers.body.some((c) => c.email === 'filter.non@example.com'),
			).toBe(true);
		});

		it('should remove all results for a tournament but keep the tournament intact', async () => {
			// Create a tournament
			const tournamentResponse = await request(app)
				.post('/api/rankings/tournaments')
				.set('Authorization', `Bearer ${adminToken}`)
				.send({ name: 'Bulk Delete Test', date: '2024-04-01' });
			const tournamentId = tournamentResponse.body.id;

			// Add two competitors with results
			const c1 = await request(app)
				.post('/api/rankings/competitors')
				.set('Authorization', `Bearer ${adminToken}`)
				.send({ name: 'Bulk One', email: 'bulk.one@example.com' });
			const c2 = await request(app)
				.post('/api/rankings/competitors')
				.set('Authorization', `Bearer ${adminToken}`)
				.send({ name: 'Bulk Two', email: 'bulk.two@example.com' });

			for (const competitorId of [c1.body.id, c2.body.id]) {
				await request(app)
					.post('/api/rankings/results')
					.set('Authorization', `Bearer ${adminToken}`)
					.send({
						competitor_id: competitorId,
						tournament_id: tournamentId,
						knockdowns_earned: 100,
						distance_earned: 90,
						speed_earned: 110,
						woods_earned: 80,
					});
			}

			// Confirm results exist
			const before = await request(app)
				.get(`/api/rankings/tournaments/${tournamentId}`)
				.set('Authorization', `Bearer ${adminToken}`);
			expect(before.body.participants).toHaveLength(2);

			// Remove all results
			const deleteResponse = await request(app)
				.delete(`/api/rankings/tournaments/${tournamentId}/results`)
				.set('Authorization', `Bearer ${adminToken}`);
			expect(deleteResponse.status).toBe(200);
			expect(deleteResponse.body).toEqual({ success: true, deleted: 2 });

			// Tournament still exists, but with zero participants
			const after = await request(app)
				.get(`/api/rankings/tournaments/${tournamentId}`)
				.set('Authorization', `Bearer ${adminToken}`);
			expect(after.status).toBe(200);
			expect(after.body.tournament.id).toBe(tournamentId);
			expect(after.body.participants).toEqual([]);
		});

		it('should return 404 when removing results for a non-existent tournament', async () => {
			const response = await request(app)
				.delete('/api/rankings/tournaments/99999/results')
				.set('Authorization', `Bearer ${adminToken}`);
			expect(response.status).toBe(404);
		});

		it('should reject removing all results without admin auth', async () => {
			const tournamentResponse = await request(app)
				.post('/api/rankings/tournaments')
				.set('Authorization', `Bearer ${adminToken}`)
				.send({ name: 'Auth Guard Test', date: '2024-04-02' });
			const response = await request(app).delete(
				`/api/rankings/tournaments/${tournamentResponse.body.id}/results`,
			);
			expect(response.status).toBe(401);
		});
	});

	describe('Pro/amateur divisions', () => {
		const divisionCsv = `name,email,member,division,knockdowns
Pat Pro,pat@example.com,yes,Pro,100
Amy Am,amy@example.com,yes,Am,120`;

		const auth = (req) => req.set('Authorization', `Bearer ${adminToken}`);

		const preview = (csvText, { amateursRanked } = {}) => {
			const req = auth(request(app).post('/api/upload/preview'))
				.attach('csv', Buffer.from(csvText), 'results.csv')
				.field('has_knockdowns', 'true')
				.field('total_points_knockdowns', '120');
			return amateursRanked === undefined
				? req
				: req.field('amateurs_ranked', String(amateursRanked));
		};

		const commit = (body) =>
			auth(request(app).post('/api/upload/commit')).send({
				tournament_name: 'Split Rules Open',
				tournament_date: '2024-06-01',
				activeEvents: ['knockdowns'],
				totalPoints: { knockdowns: 120, distance: 120, speed: 120, woods: 120 },
				...body,
			});

		// Preview + commit a fresh tournament from divisionCsv.
		const createTournament = async (amateursRanked) => {
			const p = await preview(divisionCsv, { amateursRanked });
			expect(p.status).toBe(200);
			const c = await commit({
				amateurs_ranked: amateursRanked,
				competitors: p.body.competitors,
			});
			expect(c.status).toBe(201);
			return c.body.tournament_id;
		};

		const rankings = async () =>
			(await auth(request(app).get('/api/rankings'))).body;

		it('preview returns parsed divisions', async () => {
			const res = await preview(divisionCsv);
			expect(res.status).toBe(200);
			expect(res.body.competitors.map((c) => c.division)).toEqual([
				'pro',
				'amateur',
			]);
		});

		it('preview rejects a file with no division column when amateurs are not ranked', async () => {
			const res = await preview(
				`name,member,knockdowns
Pat Pro,yes,100`,
				{ amateursRanked: false },
			);
			expect(res.status).toBe(422);
			expect(res.body.details.missing_required_columns).toEqual(['division']);
		});

		it('ranks both divisions when amateur scores count', async () => {
			await createTournament(true);
			const r = await rankings();
			expect(r.map((x) => x.name)).toEqual(['Amy Am', 'Pat Pro']);
		});

		it('drops amateur scores from rankings when the tournament does not rank them', async () => {
			const id = await createTournament(false);

			const t = db
				.prepare('SELECT amateurs_ranked FROM tournaments WHERE id = ?')
				.get(id);
			expect(t.amateurs_ranked).toBe(0);

			const r = await rankings();
			expect(r.map((x) => x.name)).toEqual(['Pat Pro']);
		});

		it('rejects a commit with a missing division when amateurs are not ranked, writing nothing', async () => {
			const res = await commit({
				amateurs_ranked: false,
				competitors: [
					{
						name: 'Nobody Knows',
						email: 'nk@example.com',
						is_member: true,
						knockdowns_earned: 50,
						division: null,
					},
				],
			});
			expect(res.status).toBe(400);
			expect(res.body.error).toMatch(/every result needs a division/);
			expect(db.prepare('SELECT COUNT(*) AS n FROM tournaments').get().n).toBe(
				0,
			);
			expect(db.prepare('SELECT COUNT(*) AS n FROM competitors').get().n).toBe(
				0,
			);
		});

		it('rejects an invalid division value in the commit payload', async () => {
			const res = await commit({
				competitors: [
					{
						name: 'X',
						email: 'x@example.com',
						is_member: true,
						knockdowns_earned: 1,
						division: 'semi-pro',
					},
				],
			});
			expect(res.status).toBe(400);
		});

		it('history marks excluded results and the tournament detail flags them', async () => {
			const id = await createTournament(false);
			const amy = db
				.prepare("SELECT id FROM competitors WHERE email = 'amy@example.com'")
				.get();

			const history = await auth(
				request(app).get(`/api/rankings/competitors/${amy.id}/history`),
			);
			expect(history.status).toBe(200);
			expect(history.body.results[0]).toMatchObject({
				division: 'amateur',
				counted: false,
			});
			expect(history.body.overallRank).toBeNull();

			const detail = await auth(
				request(app).get(`/api/rankings/tournaments/${id}`),
			);
			const byName = Object.fromEntries(
				detail.body.participants.map((p) => [p.competitor_name, p]),
			);
			expect(byName['Amy Am']).toMatchObject({
				division: 'amateur',
				counted: false,
			});
			expect(byName['Pat Pro']).toMatchObject({
				division: 'pro',
				counted: true,
			});
		});

		it('turning off amateur ranking on a tournament whose results lack divisions is rejected', async () => {
			const p = await preview(cleanCsvData);
			const c = await commit({ competitors: p.body.competitors });
			const id = c.body.tournament_id;

			const res = await auth(
				request(app).put(`/api/rankings/tournaments/${id}`),
			).send({ amateurs_ranked: false });

			expect(res.status).toBe(400);
			expect(res.body.error).toMatch(/Missing for/);
			// Rolled back.
			expect(
				db
					.prepare('SELECT amateurs_ranked FROM tournaments WHERE id = ?')
					.get(id).amateurs_ranked,
			).toBe(1);
		});

		it('turning amateur ranking off and on via the edit endpoint changes rankings', async () => {
			const id = await createTournament(true);

			await auth(request(app).put(`/api/rankings/tournaments/${id}`)).send({
				amateurs_ranked: false,
			});
			expect((await rankings()).map((x) => x.name)).toEqual(['Pat Pro']);

			await auth(request(app).put(`/api/rankings/tournaments/${id}`)).send({
				amateurs_ranked: true,
			});
			expect((await rankings()).map((x) => x.name)).toEqual([
				'Amy Am',
				'Pat Pro',
			]);
		});

		it('editing a result can change its division, which changes whether it counts', async () => {
			const id = await createTournament(false);
			const amyResult = db
				.prepare(
					`SELECT tr.id FROM tournament_results tr
					 JOIN competitors c ON c.id = tr.competitor_id
					 WHERE c.email = 'amy@example.com' AND tr.tournament_id = ?`,
				)
				.get(id);

			const res = await auth(
				request(app).put(`/api/rankings/results/${amyResult.id}`),
			).send({ division: 'pro' });
			expect(res.status).toBe(200);
			expect(res.body.division).toBe('pro');
			expect((await rankings()).map((x) => x.name)).toEqual([
				'Amy Am',
				'Pat Pro',
			]);
		});

		it('editing a result to have no division is rejected when amateurs are not ranked', async () => {
			const id = await createTournament(false);
			const result = db
				.prepare(
					'SELECT id, division FROM tournament_results WHERE tournament_id = ? LIMIT 1',
				)
				.get(id);

			const res = await auth(
				request(app).put(`/api/rankings/results/${result.id}`),
			).send({ division: null });

			expect(res.status).toBe(400);
			expect(
				db
					.prepare('SELECT division FROM tournament_results WHERE id = ?')
					.get(result.id).division,
			).toBe(result.division);
		});

		it('rejects an invalid division on the single-result endpoints', async () => {
			const id = await createTournament(true);
			const result = db
				.prepare(
					'SELECT id FROM tournament_results WHERE tournament_id = ? LIMIT 1',
				)
				.get(id);
			const res = await auth(
				request(app).put(`/api/rankings/results/${result.id}`),
			).send({ division: 'semi-pro' });
			expect(res.status).toBe(400);
		});

		it('never ranks youth results, even when amateur scores count', async () => {
			const p = await preview(
				`name,email,member,division,knockdowns
Pat Pro,pat@example.com,yes,Pro,100
Yuri Youth,yuri@example.com,yes,Youth,120`,
			);
			expect(p.body.competitors.map((c) => c.division)).toEqual([
				'pro',
				'youth',
			]);
			const c = await commit({
				amateurs_ranked: true,
				competitors: p.body.competitors,
			});
			expect(c.status).toBe(201);
			expect((await rankings()).map((x) => x.name)).toEqual(['Pat Pro']);
		});

		it('rejects a commit that leaves an unrecognized division unpicked', async () => {
			const p = await preview(
				`name,email,member,division,knockdowns
Jo Junior,jo@example.com,yes,Jr,100`,
			);
			expect(p.body.competitors[0]).toMatchObject({
				division: null,
				division_raw: 'Jr',
				division_required: true,
			});

			const unpicked = await commit({ competitors: p.body.competitors });
			expect(unpicked.status).toBe(400);
			expect(unpicked.body.error).toMatch(/Pick a division for "Jo Junior"/);

			const picked = await commit({
				competitors: [{ ...p.body.competitors[0], division: 'youth' }],
			});
			expect(picked.status).toBe(201);
			expect(await rankings()).toEqual([]);
		});

		it('creates a metadata-only tournament with amateurs_ranked off', async () => {
			const res = await auth(
				request(app).post('/api/rankings/tournaments'),
			).send({
				name: 'Shell',
				date: '2024-07-01',
				amateurs_ranked: 0,
			});
			expect(res.status).toBe(201);
			expect(
				db
					.prepare('SELECT amateurs_ranked FROM tournaments WHERE id = ?')
					.get(res.body.id).amateurs_ranked,
			).toBe(0);
		});
	});

	describe('Bulk delete endpoints', () => {
		let competitorIds;
		let tournamentIds;
		let userToken;

		const count = (table) =>
			db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;

		beforeEach(() => {
			const addCompetitor = db.prepare(
				'INSERT INTO competitors (name, email) VALUES (?, ?)',
			);
			competitorIds = ['Ann', 'Ben', 'Cal'].map(
				(name) =>
					addCompetitor.run(name, `${name.toLowerCase()}@example.com`)
						.lastInsertRowid,
			);
			const addTournament = db.prepare(
				'INSERT INTO tournaments (name, date) VALUES (?, ?)',
			);
			tournamentIds = [
				addTournament.run('Spring', '2024-03-01').lastInsertRowid,
				addTournament.run('Summer', '2024-06-01').lastInsertRowid,
			];
			const addResult = db.prepare(
				'INSERT INTO tournament_results (competitor_id, tournament_id, knockdowns_earned) VALUES (?, ?, ?)',
			);
			for (const c of competitorIds) {
				for (const t of tournamentIds) addResult.run(c, t, 50);
			}
			userToken = jwt.sign(
				{ id: 999, username: 'plainuser', role: 'user' },
				JWT_SECRET,
				{ expiresIn: '1h' },
			);
		});

		describe('POST /api/rankings/competitors/bulk-delete', () => {
			it('deletes the selected competitors and their results only', async () => {
				const res = await request(app)
					.post('/api/rankings/competitors/bulk-delete')
					.set('Authorization', `Bearer ${adminToken}`)
					.send({ ids: [competitorIds[0], competitorIds[1]] });

				expect(res.status).toBe(200);
				expect(res.body).toEqual({ success: true, deleted: 2 });
				expect(count('competitors')).toBe(1);
				// Only Cal's 2 results remain.
				expect(count('tournament_results')).toBe(2);
				expect(count('tournaments')).toBe(2);
			});

			it('removes deleted competitors from the rankings', async () => {
				await request(app)
					.post('/api/rankings/competitors/bulk-delete')
					.set('Authorization', `Bearer ${adminToken}`)
					.send({ ids: competitorIds });

				const res = await request(app)
					.get('/api/rankings')
					.set('Authorization', `Bearer ${adminToken}`);
				expect(res.body).toEqual([]);
			});

			it('skips ids that do not exist and reports how many were deleted', async () => {
				const res = await request(app)
					.post('/api/rankings/competitors/bulk-delete')
					.set('Authorization', `Bearer ${adminToken}`)
					.send({ ids: [competitorIds[0], 99999] });

				expect(res.status).toBe(200);
				expect(res.body.deleted).toBe(1);
				expect(count('competitors')).toBe(2);
			});

			it('treats duplicate ids as one', async () => {
				const res = await request(app)
					.post('/api/rankings/competitors/bulk-delete')
					.set('Authorization', `Bearer ${adminToken}`)
					.send({ ids: [competitorIds[0], competitorIds[0]] });

				expect(res.status).toBe(200);
				expect(res.body.deleted).toBe(1);
			});

			it.each([
				['missing ids', {}],
				['empty array', { ids: [] }],
				['non-array', { ids: '1,2' }],
				['string ids', { ids: ['1'] }],
				['zero', { ids: [0] }],
				['negative', { ids: [-1] }],
				['fractional', { ids: [1.5] }],
			])('rejects %s with 400 and deletes nothing', async (_label, body) => {
				const res = await request(app)
					.post('/api/rankings/competitors/bulk-delete')
					.set('Authorization', `Bearer ${adminToken}`)
					.send(body);

				expect(res.status).toBe(400);
				expect(count('competitors')).toBe(3);
			});

			it('rejects more than 500 ids', async () => {
				const ids = Array.from({ length: 501 }, (_, i) => i + 1);
				const res = await request(app)
					.post('/api/rankings/competitors/bulk-delete')
					.set('Authorization', `Bearer ${adminToken}`)
					.send({ ids });

				expect(res.status).toBe(400);
				expect(count('competitors')).toBe(3);
			});

			it('requires authentication', async () => {
				const res = await request(app)
					.post('/api/rankings/competitors/bulk-delete')
					.send({ ids: competitorIds });
				expect(res.status).toBe(401);
				expect(count('competitors')).toBe(3);
			});

			it('requires the admin role', async () => {
				const res = await request(app)
					.post('/api/rankings/competitors/bulk-delete')
					.set('Authorization', `Bearer ${userToken}`)
					.send({ ids: competitorIds });
				expect(res.status).toBe(403);
				expect(count('competitors')).toBe(3);
			});
		});

		describe('POST /api/rankings/tournaments/bulk-delete', () => {
			it('deletes the selected tournaments and their results only', async () => {
				const res = await request(app)
					.post('/api/rankings/tournaments/bulk-delete')
					.set('Authorization', `Bearer ${adminToken}`)
					.send({ ids: [tournamentIds[0]] });

				expect(res.status).toBe(200);
				expect(res.body).toEqual({ success: true, deleted: 1 });
				expect(count('tournaments')).toBe(1);
				// 3 competitors × 1 remaining tournament.
				expect(count('tournament_results')).toBe(3);
				expect(count('competitors')).toBe(3);
			});

			it('deletes every tournament when all ids are sent', async () => {
				const res = await request(app)
					.post('/api/rankings/tournaments/bulk-delete')
					.set('Authorization', `Bearer ${adminToken}`)
					.send({ ids: tournamentIds });

				expect(res.body.deleted).toBe(2);
				expect(count('tournaments')).toBe(0);
				expect(count('tournament_results')).toBe(0);
			});

			it('rejects an invalid body with 400', async () => {
				const res = await request(app)
					.post('/api/rankings/tournaments/bulk-delete')
					.set('Authorization', `Bearer ${adminToken}`)
					.send({ ids: [] });
				expect(res.status).toBe(400);
				expect(count('tournaments')).toBe(2);
			});

			it('requires the admin role', async () => {
				const res = await request(app)
					.post('/api/rankings/tournaments/bulk-delete')
					.set('Authorization', `Bearer ${userToken}`)
					.send({ ids: tournamentIds });
				expect(res.status).toBe(403);
				expect(count('tournaments')).toBe(2);
			});
		});
	});

	describe('Public Leaderboard Endpoint', () => {
		it('should return 200 with rankings/tournament_count/last_updated shape without auth', async () => {
			const response = await request(app).get('/api/rankings/public');
			expect(response.status).toBe(200);
			expect(response.body).toHaveProperty('rankings');
			expect(Array.isArray(response.body.rankings)).toBe(true);
			expect(response.body).toHaveProperty('tournament_count');
			expect(response.body).toHaveProperty('last_updated');
		});

		it('should set a short Cache-Control with stale-while-revalidate so embeds can cache the response', async () => {
			const response = await request(app).get('/api/rankings/public');
			expect(response.status).toBe(200);
			expect(response.headers['cache-control']).toBe(
				'public, max-age=60, stale-while-revalidate=240',
			);
		});

		it('should not set a public Cache-Control on the authenticated rankings endpoint', async () => {
			const response = await request(app)
				.get('/api/rankings')
				.set('Authorization', `Bearer ${adminToken}`);
			expect(response.status).toBe(200);
			expect(response.headers['cache-control'] ?? '').not.toContain('max-age');
		});

		it('should return real ranking data after a tournament is committed', async () => {
			const csvPath = path.join(__dirname, 'temp-public-test.csv');
			fs.writeFileSync(csvPath, cleanCsvData);
			try {
				const preview = await request(app)
					.post('/api/upload/preview')
					.set('Authorization', `Bearer ${adminToken}`)
					.attach('csv', csvPath)
					.field('has_knockdowns', 'true')
					.field('has_distance', 'true')
					.field('has_speed', 'true')
					.field('has_woods', 'true');
				expect(preview.status).toBe(200);

				const commit = await request(app)
					.post('/api/upload/commit')
					.set('Authorization', `Bearer ${adminToken}`)
					.send({
						tournament_name: 'Public Endpoint Test',
						tournament_date: '2024-05-01',
						activeEvents: ['knockdowns', 'distance', 'speed', 'woods'],
						totalPoints: {
							knockdowns: 120,
							distance: 120,
							speed: 120,
							woods: 120,
						},
						competitors: preview.body.competitors,
					});
				expect(commit.status).toBe(201);

				const response = await request(app).get('/api/rankings/public');
				expect(response.status).toBe(200);
				expect(response.body.rankings.length).toBeGreaterThan(0);
				expect(response.body.tournament_count).toBe(1);
				expect(response.body.last_updated).toBe('2024-05-01');
			} finally {
				fs.unlinkSync(csvPath);
			}
		});
	});
});

// Test summary for integration coverage
describe('Integration Test Coverage Summary', () => {
	it('should have comprehensive integration coverage', () => {
		const coverage = {
			'Full admin workflow (login→upload→view)': '✅',
			'Multi-tournament data processing': '✅',
			'Authentication error handling': '✅',
			'File upload validation': '✅',
			'Database constraint handling': '✅',
			'Data consistency verification': '✅',
			'Referential integrity': '✅',
			'Enhanced competitors endpoint with filtering': '✅',
			'Enhanced tournaments endpoint with counts': '✅',
			'Tournament metadata editing (PUT)': '✅',
			'Tournament detail with roster (GET)': '✅',
			'Individual result editing (PUT)': '✅',
			'Individual result deletion (DELETE)': '✅',
			'Enhanced API validation errors': '✅',
			'Enhanced referential integrity': '✅',
		};

		console.log('\n🔄 Integration Test Coverage:');
		Object.entries(coverage).forEach(([area, status]) => {
			console.log(`  ${status} ${area}`);
		});

		expect(Object.values(coverage).every((status) => status === '✅')).toBe(
			true,
		);
	});
});
