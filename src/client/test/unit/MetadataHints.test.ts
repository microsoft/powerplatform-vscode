/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { expect } from 'chai';
import { getMetadataHints, readMetadataDefinitions } from '../../../common/power-pages/MetadataHints';

describe('Power Pages metadata hints', () => {
    const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const role = `- adx_name: Authenticated Users\n  adx_webroleid: ${id}\n`;
    const roles = new Map(readMetadataDefinitions(role, 'webrole.yml').map(definition => [definition.id, definition.name]));

    it('reads named records in aggregate, individual, and mixed-prefix PAC formats', () => {
        expect(roles.get(id)).to.equal('Authenticated Users');
        expect(readMetadataDefinitions(`mspp_name: 'Editors: team'\nmspp_webroleid: ${id}`, 'Editors.webrole.yml')[0].name).to.equal('Editors: team');
        expect(readMetadataDefinitions(`name: Authenticated Users\nid: ${id}`, 'Authenticated.webrole.yml')[0].name).to.equal('Authenticated Users');
        expect(readMetadataDefinitions(`adx_name: Mixed prefixes\nid: ${id}`, 'website.yml')[0].name).to.equal('Mixed prefixes');
        expect(readMetadataDefinitions('- adx_name: [unfinished', 'webrole.yml')).to.deep.equal([]);
    });

    it('places each table and non-table association label after the original GUID', () => {
        for (const key of ['adx_entitypermission_webrole', 'adx_webpageaccesscontrolrule_webrole', 'adx_websiteaccess_webrole',
            'entitypermission_webrole', 'webpageaccesscontrolrule_webrole', 'websiteaccess_webrole']) {
            const source = `${key}:\r\n- '${id.toUpperCase()}' # retained comment\r\n- ${id}\r\n`;
            const hints = getMetadataHints(source, false);
            expect(hints.map(hint => roles.get(hint.id ?? ''))).to.deep.equal(['Authenticated Users', 'Authenticated Users']);
            expect(source.slice(0, hints[0].offset)).to.equal(`${key}:\r\n- '${id.toUpperCase()}'`);
            expect(source.slice(hints[1].offset, hints[1].offset + 2)).to.equal('\r\n');
        }
    });

    it('finds GUID values in flow lists and fields but ignores YAML keys, comments, and block text', () => {
        const source = `adx_webroleid: "${id}"\nadx_entitypermission_webrole: [${id}, ${id}]\n` +
            `unrelated: ${id}\n# adx_webroleid: ${id}\ncopy: |\n  adx_webroleid: ${id}\n`;
        expect(getMetadataHints(source, false)).to.have.length(4);
        expect(getMetadataHints(`${id}: value`, false)).to.deep.equal([]);
        expect(getMetadataHints(`id: ${id}`, false)).to.deep.equal([{ offset: 40, id }]);
        expect(getMetadataHints('adx_webroleid: [unfinished', false)).to.deep.equal([]);
    });

    it('recognizes all six numeric scope choices only in table permission metadata', () => {
        for (let index = 0; index < 6; index++) {
            for (const prefix of ['', 'adx_', 'mspp_']) {
                const source = `${prefix}scope: ${756150000 + index} # scope`;
                expect(getMetadataHints(source, true)).to.deep.equal([{ offset: prefix.length + 16, scope: 756150000 + index }]);
                expect(getMetadataHints(source, false)).to.deep.equal([]);
            }
        }
        for (const value of ['756150006', '-1', '"756150000"', '756150000.5', 'null']) {
            expect(getMetadataHints(`adx_scope: ${value}`, true)).to.deep.equal([]);
        }
    });

    it('recognizes GUIDs and scope values in mixed-prefix exports', () => {
        const source = `adx_entitypermission_webrole:\n- ${id}\nscope: 756150004`;
        const hints = getMetadataHints(source, true);
        expect(hints).to.have.length(2);
        expect(hints[0].id).to.equal(id);
        expect(hints[1].scope).to.equal(756150004);
        expect(getMetadataHints('entitypermission_webrole:\n- unknown', true)).to.deep.equal([]);
    });

    it('does not define a parent or publishing state using the child record name', () => {
        const pageId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
        const source = `adx_name: Profile\nadx_parentpageid: ${id}\nadx_publishingstateid: ${id}\nadx_webpageid: ${pageId}`;
        expect(readMetadataDefinitions(source, 'Profile.webpage.yml').map(definition => definition.id)).to.deep.equal([pageId]);
        expect(readMetadataDefinitions(`adx_name: Profile\nadx_parentpageid: ${id}`, 'Profile.webpage.yml')).to.deep.equal([]);
        expect(readMetadataDefinitions(`adx_entityname: Accounts\nadx_entitypermissionid: ${id}`, 'Accounts.tablepermission.yml')[0].name).to.equal('Accounts');
        expect(readMetadataDefinitions(`name: "Editors\\nteam\\u202e"\nid: ${id}`, 'Editors.webrole.yml')[0].name).to.equal('Editors team');
    });
});
