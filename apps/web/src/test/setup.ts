import '@angular/compiler';
import { setupTestBed } from '@analogjs/vitest-angular/setup-testbed';
import { afterEach, vi } from 'vitest';
import { resetServerFunctionMocks, serverFunctionMocks } from './server-function-mocks';

setupTestBed({ zoneless: true, teardown: { destroyAfterEach: false } });

vi.mock('@analogjs/router', async (importOriginal) => {
	const router = await importOriginal<typeof import('@analogjs/router')>();

	return {
		...router,
		injectServerFn: () => serverFunctionMocks.resource,
		injectServerFnMutation: () => serverFunctionMocks.mutation,
	};
});

afterEach(resetServerFunctionMocks);