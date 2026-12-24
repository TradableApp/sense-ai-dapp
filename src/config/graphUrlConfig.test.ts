import { describe, expect, it } from 'vitest';

import { assertGraphUrlConfig, GraphUrlConfigError } from './graphUrlConfig';

// Made up: no real key or subgraph id.
const KEY = 'made-up-key';
const SUBGRAPH = 'made-up-subgraph';
const GATEWAY = `https://gateway.thegraph.com/api/${KEY}/subgraphs/id/${SUBGRAPH}`;
const STUDIO = `https://api.studio.thegraph.com/query/12345/${SUBGRAPH}/version/latest`;
const LOCAL_PATH = '/subgraphs/name/sense-ai';

const check = (mode: string, value?: string) => () =>
	assertGraphUrlConfig(mode, { VITE_THE_GRAPH_API_URL: value });

const messageOf = (run: () => void): string => {
	try {
		run();
	} catch (error) {
		return (error as Error).message;
	}
	throw new Error('expected the check to throw');
};

describe('the subgraph address setting', () => {
	// `production` stands for any mode the check does not know: the address must be set and well
	// formed there too. Only the mode named `mainnet` refuses Studio (below).
	describe.each(['testnet', 'mainnet', 'production'])('for a %s build', mode => {
		it('takes a gateway address', () => {
			expect(check(mode, GATEWAY)).not.toThrow();
		});

		it.each([
			['unset', undefined],
			['empty', ''],
		])('is refused when %s', (_, value) => {
			expect(check(mode, value)).toThrow(GraphUrlConfigError);
			expect(messageOf(check(mode, value))).toContain('got nothing');
		});

		it.each([
			['plain http', `http://gateway.thegraph.com/api/${KEY}/subgraphs/id/${SUBGRAPH}`],
			['plain http on a loopback host', `http://localhost:8000${LOCAL_PATH}`],
			['another scheme', `wss://gateway.thegraph.com/api/${KEY}`],
			['no scheme', `gateway.thegraph.com/api/${KEY}`],
			['a relative path', LOCAL_PATH],
			['no host', 'https://'],
			['no path', 'https://gateway.thegraph.com'],
			['an empty path', 'https://gateway.thegraph.com/'],
			['a user name', `https://user@gateway.thegraph.com/api/${KEY}`],
			['a user name and password', `https://user:pw@gateway.thegraph.com/api/${KEY}`],
			['a fragment', `${GATEWAY}#a`],
			['an empty fragment', `${GATEWAY}#`],
			['a query string', `${GATEWAY}?key=${KEY}`],
			['an empty query string', `${GATEWAY}?`],
			['white space inside it', `https://gateway.thegraph.com/api/ ${KEY}`],
			['white space around it', ` ${GATEWAY} `],
			['a bare key', 'ab'.repeat(16)],
			['its host in upper case', GATEWAY.replace('gateway.thegraph.com', 'Gateway.TheGraph.com')],
			['the default port', GATEWAY.replace('.com/', '.com:443/')],
			// Graph Explorer shows the address with the key still to be filled in.
			['an unfilled key placeholder', GATEWAY.replace(KEY, '[api-key]')],
			['an empty path segment', GATEWAY.replace(KEY, '')],
		])('is refused with %s', (_, value) => {
			expect(check(mode, value)).toThrow(GraphUrlConfigError);
		});

		it('takes a path that ends in a slash', () => {
			expect(check(mode, `${GATEWAY}/`)).not.toThrow();
		});
	});

	describe('for a Subgraph Studio address', () => {
		it.each([
			['as Studio gives it', STUDIO],
			['in upper case', STUDIO.replace('api.studio.thegraph.com', 'API.Studio.TheGraph.COM')],
			['with a trailing dot', STUDIO.replace('.com/', '.com./')],
			['with a port', STUDIO.replace('.com/', '.com:8443/')],
			['on a sub-domain', STUDIO.replace('api.studio', 'eu.api.studio')],
		])('stops a mainnet build and names the gateway instead, %s', (_, value) => {
			const message = messageOf(check('mainnet', value));

			expect(check('mainnet', value)).toThrow(GraphUrlConfigError);
			expect(message).toContain('Subgraph Studio');
			expect(message).toContain('https://gateway.thegraph.com/api/…/subgraphs/id/…');
		});

		it.each(['testnet', 'production', 'localnet', 'test'])('lets a %s build through', mode => {
			expect(check(mode, STUDIO)).not.toThrow();
		});

		it('compares the host only: another host, or a path that names Studio, is not Studio', () => {
			expect(check('mainnet', 'https://notapi.studio.thegraph.com/query/1')).not.toThrow();
			expect(check('mainnet', 'https://graph.example/api.studio.thegraph.com')).not.toThrow();
		});
	});

	describe.each(['localnet', 'test'])('for a %s run', mode => {
		it('may be unset or empty', () => {
			expect(check(mode)).not.toThrow();
			expect(check(mode, '')).not.toThrow();
		});

		it.each(['localhost', '127.0.0.1', '[::1]'])('takes plain http on %s', host => {
			expect(check(mode, `http://${host}:8000${LOCAL_PATH}`)).not.toThrow();
		});

		it('takes an https address', () => {
			expect(check(mode, GATEWAY)).not.toThrow();
		});

		it.each([
			['plain http on another host', `http://graph.example${LOCAL_PATH}`],
			['another scheme on a loopback host', `ws://localhost:8000${LOCAL_PATH}`],
			['no scheme', `localhost:8000${LOCAL_PATH}`],
			['no path', 'http://localhost:8000'],
			['a query string', `http://localhost:8000${LOCAL_PATH}?a=1`],
		])('is refused with %s', (_, value) => {
			expect(check(mode, value)).toThrow(GraphUrlConfigError);
		});
	});

	describe('when it is refused', () => {
		it('names the setting, the mode and the shape of the value', () => {
			const message = messageOf(check('testnet', `${GATEWAY}#a`));

			expect(message).toContain('VITE_THE_GRAPH_API_URL');
			expect(message).toContain('testnet');
			expect(message).toContain(`${GATEWAY.length + 2} characters`);
		});

		it.each([
			['a malformed address', 'testnet', `${GATEWAY}?a=1`],
			['a Studio address', 'mainnet', STUDIO],
			['text that is no address', 'mainnet', `${KEY}/${SUBGRAPH}`],
		])('never prints the path or a key of %s', (_, mode, value) => {
			const message = messageOf(check(mode, value));

			expect(message).not.toContain(value);
			expect(message).not.toContain(KEY);
			expect(message).not.toContain(SUBGRAPH);
			expect(message).not.toContain('12345');
		});

		it('never prints the host, user name or password of a malformed address', () => {
			const message = messageOf(
				check('mainnet', `https://made-up-user:made-up-pw@graph.example/api/${KEY}`),
			);

			expect(message).not.toContain('graph.example');
			expect(message).not.toContain('made-up-user');
			expect(message).not.toContain('made-up-pw');
			expect(message).not.toContain(KEY);
		});

		it('is an error with its own name', () => {
			expect(new GraphUrlConfigError('reason').name).toBe('GraphUrlConfigError');
		});
	});
});
