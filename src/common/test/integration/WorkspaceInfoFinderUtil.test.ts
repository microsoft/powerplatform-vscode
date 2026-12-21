/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { expect } from 'chai';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { getPortalsOrgURLs } from '../../utilities/WorkspaceInfoFinderUtil';

suite('getPortalsOrgURLs', () => {
    let tempDir: string;

    setup(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'portal-manifests-test-'));
    });

    teardown(() => {
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    test('keeps the extension host responsive and finds manifests inside .portalconfig', async () => {
        const configDir = path.join(tempDir, 'site', '.portalconfig');
        fs.mkdirSync(configDir, { recursive: true });
        fs.writeFileSync(path.join(configDir, 'contoso-manifest.yml'), '');
        let responsive = false;
        const heartbeat = setImmediate(() => {
            responsive = true;
        });
        try {
            const portals = await getPortalsOrgURLs([{ uri: tempDir, name: 'project' }]);

            expect(responsive, 'manifest scanning blocked the extension host event loop').to.equal(true);
            expect(portals).to.deep.equal([{ orgURL: 'contoso', isManifestExists: true }]);
        } finally {
            clearImmediate(heartbeat);
        }
    });

    test('ignores manifests in dependency and Git metadata folders', async () => {
        for (const folder of ['node_modules', '.git']) {
            const configDir = path.join(tempDir, folder, '.portalconfig');
            fs.mkdirSync(configDir, { recursive: true });
            fs.writeFileSync(path.join(configDir, 'ignored-manifest.yml'), '');
        }

        expect(await getPortalsOrgURLs([{ uri: tempDir, name: 'project' }])).to.deep.equal([
            { orgURL: '', isManifestExists: false }
        ]);
    });

    test('ignores dependency folders when the workspace path contains braces', async () => {
        const braceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'portal-manifests-{a,b}-'));
        try {
            const configDir = path.join(braceRoot, 'node_modules', '.portalconfig');
            fs.mkdirSync(configDir, { recursive: true });
            fs.writeFileSync(path.join(configDir, 'ignored-manifest.yml'), '');

            expect(await getPortalsOrgURLs([{ uri: braceRoot, name: 'project' }])).to.deep.equal([
                { orgURL: '', isManifestExists: false }
            ]);
        } finally {
            fs.rmSync(braceRoot, { recursive: true, force: true });
        }
    });

    test('returns no portals without workspace folders', async () => {
        expect(await getPortalsOrgURLs(null)).to.deep.equal([]);
        expect(await getPortalsOrgURLs([])).to.deep.equal([]);
    });
});
