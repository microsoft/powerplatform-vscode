/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { PowerPagesClientName } from './constants';
import { getFeatureConfigs } from './ecsFeatureUtil';

export const {
    feature: EnableSiteRuntimePreview
} = getFeatureConfigs({
    teamName: PowerPagesClientName,
    description: 'Enable Site Runtime Preview in VS Code Desktop',
    fallback: {
        enableSiteRuntimePreview: false,
    },
});

export const {
    feature: EnableActionsHub
} = getFeatureConfigs({
    teamName: PowerPagesClientName,
    description: 'Enable Actions Hub Panel in VS Code Desktop',
    fallback: {
        enableActionsHub: true,
    },
});

export const {
    feature: EnableServerLogicChanges
} = getFeatureConfigs({
    teamName: PowerPagesClientName,
    description: 'Enable Server Logic Changes in VSCode (web & desktop)',
    fallback: {
        enableServerLogicChanges: false,
    },
})

export const {
    feature: EnableCodeQlScan
} = getFeatureConfigs({
    teamName: PowerPagesClientName,
    description: 'Enable CodeQl Scan in VSCode Desktop',
    fallback: {
        enableCodeQlScan: false,
    }
})

export const {
    feature: EnableOpenInDesktop
} = getFeatureConfigs({
    teamName: PowerPagesClientName,
    description: 'Enable Open in Desktop functionality in VSCode Web',
    fallback: {
        enableOpenInDesktop: false,
    }
});

export const {
    feature: EnableDuplicateFileHandling
} = getFeatureConfigs({
    teamName: PowerPagesClientName,
    description: 'Enable duplicate file handling for webpage folders',
    fallback: {
        enableDuplicateFileHandling: true,
        disallowedDuplicateFileHandlingOrgs: "",
    }
});

export const {
    feature: EnableBlogSupport
} = getFeatureConfigs({
    teamName: PowerPagesClientName,
    description: 'Enable blog file support in VSCode (web & desktop)',
    fallback: {
        enableBlogSupport: true,
    }
});

export const {
    feature: EnableMetadataDiff
} = getFeatureConfigs({
    teamName: PowerPagesClientName,
    description: 'Enable Metadata Diff comparison in VS Code Desktop',
    fallback: {
        enableMetadataDiff: true,
    }
});

export const {
    feature: EnableMetadataGraph
} = getFeatureConfigs({
    teamName: PowerPagesClientName,
    description: 'Enable the site metadata graph in VS Code (web & desktop)',
    fallback: {
        enableMetadataGraph: true,
    }
});

export const {
    feature: EnablePacCreateFromHome
} = getFeatureConfigs({
    teamName: PowerPagesClientName,
    description: 'Enable the PAC CLI create deep link (pacCreate) launched from the Power Pages home page',
    fallback: {
        enablePacCreateFromHome: false,
    }
});
