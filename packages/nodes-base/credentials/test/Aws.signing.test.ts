import type { IHttpRequestOptions } from 'n8n-workflow';

import { Aws } from '../Aws.credentials';
import type { AwsIamCredentialsType } from '../common/aws/types';
import { buildSmithyHttpRequest, splitPathAndQuery } from '../common/aws/utils';

type SignOpts = Parameters<typeof buildSmithyHttpRequest>[0];

// Pure, deterministic helpers. No signer, no credential wiring.
describe('AWS signing helpers (unit)', () => {
	describe('splitPathAndQuery', () => {
		it('returns an empty query when there is no search string', () => {
			expect(splitPathAndQuery('/bucket/key')).toEqual({ path: '/bucket/key', query: {} });
		});

		it('preserves the raw path without normalizing or decoding it', () => {
			// S3 keys must sign against the exact bytes, so dot-segments and percent
			// escapes are left untouched (unlike new URL().pathname).
			expect(splitPathAndQuery('/bucket/a%2Bb/../key').path).toBe('/bucket/a%2Bb/../key');
		});

		it('keeps repeated query keys as an array', () => {
			expect(splitPathAndQuery('/?id=1&id=2&name=x')).toEqual({
				path: '/',
				query: { id: ['1', '2'], name: 'x' },
			});
		});
	});

	describe('buildSmithyHttpRequest', () => {
		const base = { host: 'sqs.eu-central-1.amazonaws.com', path: '/', method: 'POST' };

		it('lowercases header keys and drops the incoming host header', () => {
			const req = buildSmithyHttpRequest({
				...base,
				headers: { 'X-Custom-Header': 'v', Host: 'ignored' },
			} as SignOpts);

			expect(req.headers['x-custom-header']).toBe('v');
			expect(req.headers['X-Custom-Header']).toBeUndefined();
			// host comes from signOpts.host, not the incoming Host header
			expect(req.headers.host).toBe('sqs.eu-central-1.amazonaws.com');
		});

		it('injects aws4-style content-type and content-length for a string body', () => {
			const req = buildSmithyHttpRequest({ ...base, headers: {}, body: 'a=1&b=2' } as SignOpts);

			expect(req.headers['content-type']).toBe('application/x-www-form-urlencoded; charset=utf-8');
			expect(req.headers['content-length']).toBe(String(Buffer.byteLength('a=1&b=2')));
		});

		it('does not override an existing content-type', () => {
			const req = buildSmithyHttpRequest({
				...base,
				headers: { 'content-type': 'application/json' },
				body: '{"a":1}',
			} as SignOpts);

			expect(req.headers['content-type']).toBe('application/json');
		});

		it('parses host:port into hostname and numeric port', () => {
			const req = buildSmithyHttpRequest({
				...base,
				host: 'localhost:4566',
				headers: {},
			} as SignOpts);

			expect(req.hostname).toBe('localhost');
			expect(req.port).toBe(4566);
		});

		it('splits the query out of the path', () => {
			const req = buildSmithyHttpRequest({
				...base,
				path: '/?Action=ListQueues&Version=2012-11-05',
				headers: {},
			} as SignOpts);

			expect(req.path).toBe('/');
			expect(req.query).toEqual({ Action: 'ListQueues', Version: '2012-11-05' });
		});
	});
});

// End to end through the credential, with the REAL @smithy/signature-v4 signer,
// so assertions reflect what AWS actually receives.
describe('AWS signing (integration, real signer)', () => {
	const aws = new Aws();

	const credentials: AwsIamCredentialsType = {
		region: 'eu-central-1',
		accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
		secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
		customEndpoints: false,
		temporaryCredentials: false,
	};

	const baseRequest: IHttpRequestOptions = {
		qs: {},
		body: {},
		headers: {},
		url: '',
		baseURL: '',
		method: 'GET',
	};

	function signedHeadersFrom(authorization: string): string[] {
		const match = /SignedHeaders=([^,]+)/.exec(authorization);
		return match ? match[1].split(';') : [];
	}

	it('includes x-amz-content-sha256 for S3 requests (required by S3)', async () => {
		const result = await aws.authenticate(credentials, {
			...baseRequest,
			qs: { service: 's3', path: '/my-bucket/my-key.txt' },
		});

		const headers = result.headers as Record<string, string>;
		const authorization = headers.authorization ?? headers.Authorization;

		// S3 rejects SigV4 requests that omit this header, and aws4 always set it
		// for S3. The header must be present and part of the signed headers list.
		expect(headers['x-amz-content-sha256']).toBeDefined();
		expect(signedHeadersFrom(authorization)).toContain('x-amz-content-sha256');
	});

	it('omits x-amz-content-sha256 for non-S3 services (matches aws4)', async () => {
		const result = await aws.authenticate(credentials, {
			...baseRequest,
			qs: { service: 'sqs' },
		});

		const headers = result.headers as Record<string, string>;
		const authorization = headers.authorization ?? headers.Authorization;

		expect(headers['x-amz-content-sha256']).toBeUndefined();
		expect(signedHeadersFrom(authorization)).not.toContain('x-amz-content-sha256');
	});

	describe('legacy fallback', () => {
		afterEach(() => {
			delete process.env.N8N_AWS_LEGACY_SIGNER;
		});

		it('signs via aws4 when N8N_AWS_LEGACY_SIGNER=true', async () => {
			process.env.N8N_AWS_LEGACY_SIGNER = 'true';

			const result = await aws.authenticate(credentials, {
				...baseRequest,
				qs: { service: 'sqs' },
			});

			const headers = result.headers as Record<string, string>;
			// aws4 writes capitalized header keys; the smithy path lowercases them.
			// The capitalized keys prove the legacy path produced this signature.
			expect(headers.Authorization).toBeDefined();
			expect(headers.Authorization).toContain('AWS4-HMAC-SHA256');
			expect(headers.authorization).toBeUndefined();
		});
	});
});
