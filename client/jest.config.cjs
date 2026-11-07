/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: 'jsdom',
  roots: ['<rootDir>/src'],
  testMatch: ['**/__tests__/**/*.test.{ts,tsx}'],
  setupFilesAfterEnv: ['<rootDir>/jest.setup.ts'],
  transform: {
    '^.+\\.(t|j)sx?$': ['@swc/jest', {
      jsc: {
        parser: { syntax: 'typescript', tsx: true },
        transform: { react: { runtime: 'automatic' } },
        target: 'es2022',
      },
      module: { type: 'commonjs' },
    }],
  },
  // react-markdown and its unified/remark/micromark dependencies ship as ES modules only: transform them too
  transformIgnorePatterns: [
    'node_modules/(?!(?:\\.pnpm/[^/]+/node_modules/)?(?:react-markdown|remark-[^/]+|mdast-[^/]+|micromark[^/]*|unified|unist-[^/]+|hast-[^/]+|vfile[^/]*|bail|trough|devlop|is-plain-obj|decode-named-character-reference|character-entities[^/]*|property-information|space-separated-tokens|comma-separated-tokens|html-url-attributes|estree-util-[^/]+|ccount|markdown-table|zwitch|longest-streak|trim-lines|stringify-entities|style-to-js|style-to-object|inline-style-parser|parse-entities|escape-string-regexp)/)',
  ],
  moduleNameMapper: {
    '^virtual:pwa-register/react$': '<rootDir>/test/pwa-register-react.stub.ts',
    '^@/config$': '<rootDir>/test/config.stub.ts',
    '^@/(.*)$': '<rootDir>/src/$1',
    '\\.(css|less|scss)$': 'identity-obj-proxy',
  },
  clearMocks: true,
  // The full run is ~200 jsdom suites full of user-event interactions. With Jest's defaults (one worker
  // per core but one, 5 s per test) a loaded machine pushed single tests past 5 s and whole files to
  // 100-170 s, so unrelated suites failed at random. Half the cores and a 20 s ceiling keep every test
  // honest (a real hang still fails) while the run stays fast.
  maxWorkers: '50%',
  testTimeout: 20000,
};
