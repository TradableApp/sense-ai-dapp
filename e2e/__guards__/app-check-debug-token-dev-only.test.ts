// @vitest-environment node
//
// Static guard over src/ (pure Node; see the adr-0002 guard for why the environment is
// pinned per file).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { transformWithEsbuild } from 'vite';
import { describe, expect, it } from 'vitest';

/**
 * No build carries the App Check debug token.
 *
 * Vite writes the value of every `VITE_*` setting a module names into that module's output.
 * Deciding at run time not to USE the token (`shouldUseAppCheckDebugToken`) does not keep its
 * value out of the file that is served. So the setting may be named only where a build removes
 * the code: inside a block that runs under `import.meta.env.DEV`, which Vite writes as `false`
 * in every build and which no settings file can change.
 *
 * Each module that names the setting is therefore transformed the way a build transforms it,
 * with a known value for the setting, and that value must not be in the output.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC = path.join(ROOT, 'src');

const SETTING = 'VITE_APP_CHECK_DEBUG_TOKEN';
const VALUE = 'app-check-debug-token-known-value';
// The declaration of the setting's type names it and holds no value.
const DECLARATIONS = new Set([path.join(SRC, 'vite-env.d.ts')]);
const ONLY_MODULE = path.join(SRC, 'config', 'firebase.ts');

const stripComments = (source: string) =>
	source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

function listSourceFiles(dir: string): string[] {
	return readdirSync(dir).flatMap(name => {
		const full = path.join(dir, name);
		if (statSync(full).isDirectory()) return listSourceFiles(full);
		if (!/\.(ts|tsx|js|jsx)$/.test(name)) return [];
		if (/\.test\.(ts|tsx)$/.test(name)) return [];
		return [full];
	});
}

const namingFiles = listSourceFiles(SRC).filter(
	file => !DECLARATIONS.has(file) && stripComments(readFileSync(file, 'utf8')).includes(SETTING),
);

async function builtAs(file: string, dev: boolean): Promise<string> {
	const { code } = await transformWithEsbuild(readFileSync(file, 'utf8'), file, {
		define: {
			'import.meta.env.DEV': String(dev),
			[`import.meta.env.${SETTING}`]: JSON.stringify(VALUE),
		},
		minifySyntax: true,
	});
	return code;
}

describe('the App Check debug token stays out of every build', () => {
	it('is named in one module only', () => {
		expect(namingFiles).toEqual([ONLY_MODULE]);
	});

	it('is in the output of the dev server, so this guard can see it', async () => {
		expect(await builtAs(ONLY_MODULE, true)).toContain(VALUE);
	});

	it.each(namingFiles.map(file => path.relative(ROOT, file)))(
		'is not in the build output of %s',
		async file => {
			expect(await builtAs(path.join(ROOT, file), false)).not.toContain(VALUE);
		},
	);
});
