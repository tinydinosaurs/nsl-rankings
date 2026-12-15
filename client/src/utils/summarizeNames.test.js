import { describe, it, expect } from 'vitest';
import summarizeNames from './summarizeNames';

describe('summarizeNames', () => {
	it('lists every name when there are few', () => {
		expect(summarizeNames(['Alice', 'Bob'])).toBe('(Alice, Bob)');
	});

	it('lists exactly `max` names without a remainder', () => {
		expect(summarizeNames(['A', 'B', 'C'], 3)).toBe('(A, B, C)');
	});

	it('truncates past `max` and counts the rest', () => {
		expect(summarizeNames(['A', 'B', 'C', 'D', 'E', 'F', 'G'])).toBe(
			'(A, B, C, D, E and 2 more)',
		);
	});
});
