/**
 * Unit and integration tests in one run, for one combined coverage figure of the API
 * (`pnpm test:coverage:all`). Integration tests need a real MongoDB (see src/__integration__/setupEnv.ts),
 * so this runs in band.
 */
const unit = require('./jest.config.cjs');
const integration = require('./jest.integration.config.cjs');

/** @type {import('jest').Config} */
module.exports = {
  projects: [
    { ...unit, displayName: 'unit' },
    { ...integration, displayName: 'integration', maxWorkers: undefined },
  ],
  collectCoverageFrom: ['src/**/*.ts', '!src/**/__tests__/**', '!src/**/__integration__/**', '!src/scripts/**', '!src/**/*.d.ts'],
  coverageReporters: ['text-summary', 'json-summary', 'lcov'],
};
