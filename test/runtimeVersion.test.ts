import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * One Node version, written in several places.
 *
 * The image is what runs in front of merchants, so the workflows prove the
 * package on the very same version, and the manifest and the README do not claim
 * an older major. The base image is named by version AND digest: a tag alone is a
 * pointer whoever publishes it can move.
 */

function repositoryRoot(): string {
	let directory = path.dirname(fileURLToPath(import.meta.url));

	while (!existsSync(path.join(directory, 'package.json'))) {
		directory = path.dirname(directory);
	}

	return directory;
}

const read = (file: string): string => readFileSync(path.join(repositoryRoot(), file), 'utf8');

const bases = [...read('Dockerfile').matchAll(/^FROM (\S+)/gm)].map((match) => match[1] ?? '');

const imageVersion = /^node:(\d+\.\d+\.\d+)-alpine@sha256:[0-9a-f]{64}$/.exec(bases[0] ?? '')?.[1] ?? '';

test('both stages start from the same Node image, named by version and digest', () => {
	assert.equal(bases.length, 2);
	assert.notEqual(imageVersion, '', String(bases[0]));
	assert.equal(bases[1], bases[0]);
});

test('the image runs a Node major that is still maintained', () => {
	assert.ok(Number(imageVersion.split('.')[0]) >= 22, imageVersion);
});

test('the workflows prove the package on the version of the image', () => {
	for (const workflow of ['.github/workflows/ci.yml', '.github/workflows/release.yml']) {
		const versions = [...read(workflow).matchAll(/^\s*node-version(?:-file)?:\s*(\S+)/gm)].map((match) => match[1]);

		assert.deepEqual(versions, [imageVersion], workflow);
	}
});

test('the manifest and the README claim the major of the image and nothing older', () => {
	const major = imageVersion.split('.')[0];
	const { engines, devDependencies } = JSON.parse(read('package.json')) as {
		engines: { node: string };
		devDependencies: Record<string, string>;
	};

	assert.equal(engines.node, `>=${major}`);
	assert.match(devDependencies['@types/node'] ?? '', new RegExp(`^\\^${major}\\.`));
	assert.match(read('README.md'), new RegExp(`^\\| Node\\.js \\| ${major} \\|`, 'm'));
});
