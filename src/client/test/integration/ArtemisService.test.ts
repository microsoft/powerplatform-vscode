/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { expect } from "chai";
import * as sinon from "sinon";
import { ArtemisService } from "../../../common/services/ArtemisService";
import { ServiceEndpointCategory } from "../../../common/services/Constants";
import { IArtemisServiceEndpointInformation, IArtemisServiceResponse } from "../../../common/services/Interfaces";

describe("Artemis service endpoint selection", () => {
    const orgId = '12345678-1234-1234-1234-123456789abc';
    const sandbox = sinon.createSandbox();
    let successfulStamps: ServiceEndpointCategory[];
    let fetchIslandInfo: sinon.SinonStub;

    beforeEach(() => {
        successfulStamps = [ServiceEndpointCategory.TEST, ServiceEndpointCategory.PROD];
        fetchIslandInfo = sandbox.stub(ArtemisService, "fetchIslandInfo");
        fetchIslandInfo.callsFake(async (endpoints: IArtemisServiceEndpointInformation[]): Promise<IArtemisServiceResponse[]> =>
            endpoints.filter(({ stamp }) => successfulStamps.includes(stamp)).map(({ stamp }) => ({
                stamp,
                response: {
                    geoName: stamp === ServiceEndpointCategory.PROD ? 'jp' : 'us',
                    environment: stamp,
                    clusterNumber: '001',
                    geoLongName: '',
                    clusterCategory: '',
                    clusterName: '',
                    clusterType: 'IslandCluster',
                },
            })));
    });

    afterEach(() => {
        sandbox.restore();
    });

    it("prefers PROD when TEST and PROD both resolve", async () => {
        const result = await ArtemisService.getArtemisResponse(orgId);

        expect(result?.stamp).to.equal(ServiceEndpointCategory.PROD);
        expect(result?.response.geoName).to.equal('jp');
        expect(fetchIslandInfo.firstCall.args[0]).to.deep.equal(ArtemisService.convertGuidToUrls(orgId));
    });

    for (const stamp of [
        ServiceEndpointCategory.PREPROD,
        ServiceEndpointCategory.GCC,
        ServiceEndpointCategory.HIGH,
        ServiceEndpointCategory.MOONCAKE,
        ServiceEndpointCategory.DOD,
    ]) {
        it(`prefers ${stamp} when TEST also resolves`, async () => {
            successfulStamps = [ServiceEndpointCategory.TEST, stamp];

            const result = await ArtemisService.getArtemisResponse(orgId);

            expect(result?.stamp).to.equal(stamp);
            expect(result?.response.environment).to.equal(stamp);
        });
    }

    it("preserves non-TEST discovery priority when TEST also resolves", async () => {
        successfulStamps = [ServiceEndpointCategory.TEST, ServiceEndpointCategory.PREPROD, ServiceEndpointCategory.GCC];

        const result = await ArtemisService.getArtemisResponse(orgId);

        expect(result?.stamp).to.equal(ServiceEndpointCategory.PREPROD);
    });

    for (const stamp of [
        ServiceEndpointCategory.PROD,
        ServiceEndpointCategory.TEST,
        ServiceEndpointCategory.PREPROD,
        ServiceEndpointCategory.GCC,
        ServiceEndpointCategory.HIGH,
        ServiceEndpointCategory.MOONCAKE,
        ServiceEndpointCategory.DOD,
    ]) {
        it(`uses ${stamp} when it is the only successful deployment`, async () => {
            successfulStamps = [stamp];

            const result = await ArtemisService.getArtemisResponse(orgId);

            expect(result?.stamp).to.equal(stamp);
        });
    }

    it("preserves discovery priority when TEST does not resolve", async () => {
        successfulStamps = [ServiceEndpointCategory.PREPROD, ServiceEndpointCategory.PROD];

        const result = await ArtemisService.getArtemisResponse(orgId);

        expect(result?.stamp).to.equal(ServiceEndpointCategory.PREPROD);
    });

    it("prefers PROD over TEST even when other deployments resolve", async () => {
        successfulStamps = [ServiceEndpointCategory.TEST, ServiceEndpointCategory.PREPROD, ServiceEndpointCategory.PROD];

        const result = await ArtemisService.getArtemisResponse(orgId);

        expect(result?.stamp).to.equal(ServiceEndpointCategory.PROD);
    });

    it("returns null when no deployment resolves", async () => {
        successfulStamps = [];

        const result = await ArtemisService.getArtemisResponse(orgId);

        expect(result).to.equal(null);
    });

    it("returns null when discovery fails", async () => {
        fetchIslandInfo.resolves(null);

        const result = await ArtemisService.getArtemisResponse(orgId);

        expect(result).to.equal(null);
    });
});
