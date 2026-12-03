import http from 'http';
import type { AddressInfo } from 'net';
import { io as connectClient, type Socket } from 'socket.io-client';
import { SOCKET_PATH, createChatServer } from '../realtime/socket.js';
import { registerUser, startApp, stopApp, type TestUser } from './harness.js';

// Production once lost its database at the cold start of a socket instance (a transient Atlas outage):
// the failure was remembered and every later socket on that instance was refused, so browsers fell back
// to polling. Readiness must be retried on the next connection.

beforeAll(startApp);
afterAll(stopApp);

let user: TestUser;
beforeAll(async () => {
  user = await registerUser('Rita Retry');
});

const dial = (url: string, token: string): Promise<string> => new Promise(resolve => {
  const socket: Socket = connectClient(url, {
    path: SOCKET_PATH, addTrailingSlash: false, transports: ['websocket'], auth: { token }, reconnection: false, forceNew: true,
  });
  socket.once('chat:ready', () => { socket.close(); resolve('ready'); });
  socket.once('connect_error', error => { socket.close(); resolve(`refused: ${error.message}`); });
});

describe('socket readiness', () => {
  it('retries the database on the next connection after a failed start', async () => {
    let attempts = 0;
    const ready = async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('Could not connect to any servers in your MongoDB Atlas cluster');
    };
    const server = http.createServer();
    createChatServer(server, { ready, sweepIntervalMs: 60_000 });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    // The warm-up at start failed; the first socket tries again and gets in
    expect(await dial(url, user.token)).toBe('ready');
    expect(attempts).toBeGreaterThanOrEqual(2);

    await new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  });
});

describe('socket warm-up', () => {
  it('connects to the database on the first socket, not at load, when warm-up is off (serverless)', async () => {
    let attempts = 0;
    const ready = async () => {
      attempts += 1;
    };
    const server = http.createServer();
    createChatServer(server, { ready, sweepIntervalMs: 60_000, warmUp: false });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    expect(attempts).toBe(0);

    expect(await dial(url, user.token)).toBe('ready');
    expect(attempts).toBeGreaterThanOrEqual(1);

    await new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  });

  it('refuses the handshake while the database is down and accepts the next one (serverless)', async () => {
    let attempts = 0;
    const ready = async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('Could not connect to any servers in your MongoDB Atlas cluster');
    };
    const server = http.createServer();
    createChatServer(server, { ready, sweepIntervalMs: 60_000, warmUp: false });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    expect(await dial(url, user.token)).toMatch(/^refused/);
    expect(await dial(url, user.token)).toBe('ready');

    await new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  });

  it('connects at load by default (long-running server)', async () => {
    let attempts = 0;
    const server = http.createServer();
    createChatServer(server, { ready: async () => { attempts += 1; }, sweepIntervalMs: 60_000 });
    await new Promise(resolve => setImmediate(resolve));
    expect(attempts).toBe(1);
    server.close();
  });
});
