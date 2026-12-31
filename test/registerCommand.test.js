'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const registerCommands = require('../src/event/clientReady/01registerCommand');
const { syncApplicationCommands } = registerCommands;

function createMockLogger() {
    const logs = [];
    const warns = [];
    const errors = [];

    return {
        logs,
        warns,
        errors,
        log: (...args) => logs.push(args),
        warn: (...args) => warns.push(args),
        error: (...args) => errors.push(args),
    };
}

function createMockClient(initialCommands = []) {
    return {
        commands: new Map(initialCommands),
    };
}

function createMockApplicationCommands(initialCommands = [], options = {}) {
    const {
        mutateCacheOnDelete = false,
        onCreate,
        onEdit,
        onDelete,
    } = options;

    const cache = new Map(initialCommands.map((command) => [command.id, command]));
    const created = [];
    const edited = [];
    const deletedIds = [];

    return {
        cache,
        created,
        edited,
        deletedIds,
        async create(payload) {
            created.push(payload);
            if (onCreate) {
                await onCreate(payload);
            }
        },
        async edit(id, payload) {
            edited.push({ id, payload });
            if (onEdit) {
                await onEdit(id, payload);
            }
        },
        async delete(id) {
            deletedIds.push(id);
            if (onDelete) {
                await onDelete(id);
            }
            if (mutateCacheOnDelete) {
                cache.delete(id);
            }
        },
    };
}

test('(a1) prunes stale play and kill while preserving active describe', async () => {
    const playCb = () => 'play';
    const killCb = () => 'kill';
    const describeCb = () => 'describe';

    const client = createMockClient([
        ['play', playCb],
        ['kill', killCb],
    ]);
    const applicationCommands = createMockApplicationCommands([
        { id: '1', name: 'play', description: 'Play game', options: [] },
        { id: '2', name: 'kill', description: 'Kill user', options: [] },
        { id: '3', name: 'describe', description: 'Describe tanks', options: [] },
    ]);
    const localCommands = [
        {
            name: 'describe',
            description: 'Describe tanks',
            options: [],
            deleted: false,
            callback: describeCb,
        },
    ];
    const logger = createMockLogger();

    await syncApplicationCommands({ client, localCommands, applicationCommands, logger });

    assert.deepEqual(applicationCommands.deletedIds, ['1', '2']);
    assert.deepEqual(applicationCommands.created, []);
    assert.deepEqual(applicationCommands.edited, []);
    assert.equal(client.commands.get('describe'), describeCb);
    assert.equal(client.commands.has('play'), false);
    assert.equal(client.commands.has('kill'), false);
    assert.equal(logger.errors.length, 0);
});

test('(a2) empty remote cache creates active commands and issues zero deletion calls', async () => {
    const describeCb = () => 'describe';
    const client = createMockClient();
    const applicationCommands = createMockApplicationCommands([]);
    const localCommands = [
        {
            name: 'describe',
            description: 'Describe tanks',
            options: [],
            deleted: false,
            callback: describeCb,
        },
    ];
    const logger = createMockLogger();

    await syncApplicationCommands({ client, localCommands, applicationCommands, logger });

    assert.deepEqual(applicationCommands.created, [
        { name: 'describe', description: 'Describe tanks', options: [] },
    ]);
    assert.deepEqual(applicationCommands.edited, []);
    assert.deepEqual(applicationCommands.deletedIds, []);
    assert.equal(client.commands.get('describe'), describeCb);
    assert.equal(logger.errors.length, 0);
});

test('(b) creates missing active commands, edits modified commands, and preserves unchanged commands', async () => {
    const describeCb = () => 'describe';
    const unchangedCb = () => 'unchanged';
    const freshCb = () => 'fresh';

    const client = createMockClient();
    const applicationCommands = createMockApplicationCommands([
        { id: '10', name: 'describe', description: 'Old description', options: [] },
        { id: '20', name: 'unchanged', description: 'Same description', options: [] },
    ]);
    const localCommands = [
        {
            name: 'describe',
            description: 'New description',
            options: [],
            deleted: false,
            callback: describeCb,
        },
        {
            name: 'unchanged',
            description: 'Same description',
            options: [],
            deleted: false,
            callback: unchangedCb,
        },
        {
            name: 'fresh',
            description: 'Brand new command',
            options: [],
            deleted: false,
            callback: freshCb,
        },
    ];
    const logger = createMockLogger();

    await syncApplicationCommands({ client, localCommands, applicationCommands, logger });

    assert.deepEqual(applicationCommands.edited, [
        {
            id: '10',
            payload: { description: 'New description', options: [] },
        },
    ]);
    assert.deepEqual(applicationCommands.created, [
        { name: 'fresh', description: 'Brand new command', options: [] },
    ]);
    assert.deepEqual(applicationCommands.deletedIds, []);
    assert.equal(client.commands.get('describe'), describeCb);
    assert.equal(client.commands.get('unchanged'), unchangedCb);
    assert.equal(client.commands.get('fresh'), freshCb);
    assert.equal(logger.errors.length, 0);
});

test('(c1) deleted: true command present remotely is deleted once (non-mutating and mutating cache) and omitted locally', async () => {
    for (const mutateCacheOnDelete of [false, true]) {
        const killCb = () => 'kill';
        const describeCb = () => 'describe';
        const client = createMockClient([['kill', killCb]]);
        const applicationCommands = createMockApplicationCommands(
            [
                { id: 'kill-id', name: 'kill', description: 'Kill user', options: [] },
                { id: 'desc-id', name: 'describe', description: 'Describe tanks', options: [] },
            ],
            { mutateCacheOnDelete }
        );
        const localCommands = [
            {
                name: 'kill',
                description: 'Kill user',
                options: [],
                deleted: true,
                callback: killCb,
            },
            {
                name: 'describe',
                description: 'Describe tanks',
                options: [],
                deleted: false,
                callback: describeCb,
            },
        ];
        const logger = createMockLogger();

        await syncApplicationCommands({ client, localCommands, applicationCommands, logger });

        assert.deepEqual(
            applicationCommands.deletedIds,
            ['kill-id'],
            `expected single delete when mutateCacheOnDelete=${mutateCacheOnDelete}`
        );
        assert.equal(client.commands.has('kill'), false);
        assert.equal(client.commands.get('describe'), describeCb);
        assert.equal(logger.errors.length, 0);
    }
});

test('(c2) deleted: true command absent remotely performs no remote calls and is omitted from client.commands', async () => {
    const ghostCb = () => 'ghost';
    const describeCb = () => 'describe';

    const client = createMockClient([['ghost', ghostCb]]);
    const applicationCommands = createMockApplicationCommands([
        { id: 'desc-id', name: 'describe', description: 'Describe tanks', options: [] },
    ]);
    const localCommands = [
        {
            name: 'ghost',
            description: 'Ghost command',
            options: [],
            deleted: true,
            callback: ghostCb,
        },
        {
            name: 'describe',
            description: 'Describe tanks',
            options: [],
            deleted: false,
            callback: describeCb,
        },
    ];
    const logger = createMockLogger();

    await syncApplicationCommands({ client, localCommands, applicationCommands, logger });

    assert.deepEqual(applicationCommands.created, []);
    assert.deepEqual(applicationCommands.edited, []);
    assert.deepEqual(applicationCommands.deletedIds, []);
    assert.equal(client.commands.has('ghost'), false);
    assert.equal(client.commands.get('describe'), describeCb);
    assert.equal(logger.errors.length, 0);
});

test('(d) empty localCommands skips remote pruning and logs a warning', async () => {
    const existingCb = () => 'describe';
    const client = createMockClient([['describe', existingCb]]);
    const applicationCommands = createMockApplicationCommands([
        { id: '1', name: 'play', description: 'Play game', options: [] },
        { id: '2', name: 'describe', description: 'Describe tanks', options: [] },
    ]);
    const logger = createMockLogger();

    await syncApplicationCommands({ client, localCommands: [], applicationCommands, logger });

    assert.equal(logger.warns.length, 1);
    assert.deepEqual(applicationCommands.deletedIds, []);
    assert.deepEqual(applicationCommands.created, []);
    assert.deepEqual(applicationCommands.edited, []);
    assert.equal(client.commands.get('describe'), existingCb);
});

test('(e) non-empty localCommands with all deleted: true still deletes those remote commands', async () => {
    const playCb = () => 'play';
    const killCb = () => 'kill';
    const client = createMockClient([
        ['play', playCb],
        ['kill', killCb],
    ]);
    const applicationCommands = createMockApplicationCommands([
        { id: '1', name: 'play', description: 'Play game', options: [] },
        { id: '2', name: 'kill', description: 'Kill user', options: [] },
    ]);
    const localCommands = [
        { name: 'play', description: 'Play game', options: [], deleted: true, callback: playCb },
        { name: 'kill', description: 'Kill user', options: [], deleted: true, callback: killCb },
    ];
    const logger = createMockLogger();

    await syncApplicationCommands({ client, localCommands, applicationCommands, logger });

    assert.deepEqual(applicationCommands.deletedIds, ['1', '2']);
    assert.equal(logger.warns.length, 0);
    assert.equal(client.commands.size, 0);
    assert.equal(logger.errors.length, 0);
});

test('(f1) throwing remote delete logs an error and continues deleting subsequent stale commands', async () => {
    const describeCb = () => 'describe';
    const client = createMockClient([
        ['play', () => 'play'],
        ['kill', () => 'kill'],
    ]);
    const applicationCommands = createMockApplicationCommands(
        [
            { id: '1', name: 'play', description: 'Play game', options: [] },
            { id: '2', name: 'kill', description: 'Kill user', options: [] },
            { id: '3', name: 'describe', description: 'Describe tanks', options: [] },
        ],
        {
            onDelete(id) {
                if (id === '1') {
                    throw new Error('delete failed for play');
                }
            },
        }
    );
    const localCommands = [
        { name: 'describe', description: 'Describe tanks', options: [], deleted: false, callback: describeCb },
    ];
    const logger = createMockLogger();

    await syncApplicationCommands({ client, localCommands, applicationCommands, logger });

    assert.deepEqual(applicationCommands.deletedIds, ['1', '2']);
    assert.equal(logger.errors.length, 1);
    const errorMessage = String(logger.errors[0][0]);
    assert.match(errorMessage, /play/);
    assert.match(errorMessage, /1/);
    assert.equal(client.commands.get('describe'), describeCb);
    assert.equal(client.commands.has('play'), false);
    assert.equal(client.commands.has('kill'), false);
});

test('(f2) throwing remote edit logs an error, keeps existing callback, does not prune, and continues syncing', async () => {
    const describeCb = () => 'describe';
    const otherCb = () => 'other';
    const client = createMockClient();
    const applicationCommands = createMockApplicationCommands(
        [
            { id: '10', name: 'describe', description: 'Old description', options: [] },
        ],
        {
            onEdit() {
                throw new Error('edit failed');
            },
        }
    );
    const localCommands = [
        { name: 'describe', description: 'New description', options: [], deleted: false, callback: describeCb },
        { name: 'other', description: 'Other command', options: [], deleted: false, callback: otherCb },
    ];
    const logger = createMockLogger();

    await syncApplicationCommands({ client, localCommands, applicationCommands, logger });

    assert.equal(logger.errors.length, 1);
    assert.match(String(logger.errors[0][0]), /describe/);
    assert.equal(client.commands.get('describe'), describeCb);
    assert.deepEqual(applicationCommands.deletedIds, []);
    assert.deepEqual(applicationCommands.created, [
        { name: 'other', description: 'Other command', options: [] },
    ]);
    assert.equal(client.commands.get('other'), otherCb);
});

test('(f3) throwing remote create logs an error, omits failed callback, and continues syncing', async () => {
    const brokenCb = () => 'broken';
    const workingCb = () => 'working';
    const client = createMockClient();
    const applicationCommands = createMockApplicationCommands([], {
        onCreate(payload) {
            if (payload.name === 'broken') {
                throw new Error('create failed');
            }
        },
    });
    const localCommands = [
        { name: 'broken', description: 'Broken command', options: [], deleted: false, callback: brokenCb },
        { name: 'working', description: 'Working command', options: [], deleted: false, callback: workingCb },
    ];
    const logger = createMockLogger();

    await syncApplicationCommands({ client, localCommands, applicationCommands, logger });

    assert.equal(logger.errors.length, 1);
    assert.match(String(logger.errors[0][0]), /broken/);
    assert.equal(client.commands.has('broken'), false);
    assert.equal(client.commands.get('working'), workingCb);
});

test('(g) globalThis.data remains undefined after sync', async () => {
    delete globalThis.data;

    const client = createMockClient();
    const applicationCommands = createMockApplicationCommands([
        { id: '1', name: 'play', description: 'Play game', options: [] },
        { id: '2', name: 'describe', description: 'Describe tanks', options: [] },
    ]);
    const localCommands = [
        { name: 'describe', description: 'Describe tanks', options: [], deleted: false, callback: () => {} },
    ];
    const logger = createMockLogger();

    await syncApplicationCommands({ client, localCommands, applicationCommands, logger });

    assert.strictEqual(globalThis.data, undefined);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(globalThis, 'data'), false);
});

test('(h1) missing config.json in default handler logs error without calling getApplicationCommands or touching global scope', async () => {
    let getAppCommandsCalled = false;
    let guildsFetchCalled = false;
    let applicationAccessed = false;
    const logger = createMockLogger();

    const mockClient = {
        commands: new Map(),
        guilds: {
            fetch() {
                guildsFetchCalled = true;
                throw new Error('guilds.fetch should not be called');
            },
        },
        get application() {
            applicationAccessed = true;
            throw new Error('client.application should not be accessed');
        },
    };

    await registerCommands(mockClient, mockClient, {
        loadConfig() {
            const error = new Error("Cannot find module '../../../config.json'");
            error.code = 'MODULE_NOT_FOUND';
            throw error;
        },
        getApplicationCommands() {
            getAppCommandsCalled = true;
            throw new Error('getApplicationCommands should not be called');
        },
        logger,
    });

    assert.equal(logger.errors.length, 1);
    assert.equal(getAppCommandsCalled, false);
    assert.equal(guildsFetchCalled, false);
    assert.equal(applicationAccessed, false);
});

test('(h2) missing config.json real require path catches error and does not touch client.guilds or client.application', async (t) => {
    const configPath = path.resolve(__dirname, '..', 'config.json');
    if (fs.existsSync(configPath)) {
        t.skip('config.json exists on disk');
        return;
    }

    let guildsAccessed = false;
    let applicationAccessed = false;
    const capturedErrors = [];
    const originalConsoleError = console.error;
    console.error = (...args) => capturedErrors.push(args);

    const mockClient = {
        commands: new Map(),
        get guilds() {
            guildsAccessed = true;
            throw new Error('client.guilds should not be accessed');
        },
        get application() {
            applicationAccessed = true;
            throw new Error('client.application should not be accessed');
        },
    };

    try {
        await registerCommands(mockClient, mockClient);
    } finally {
        console.error = originalConsoleError;
    }

    assert.equal(capturedErrors.length, 1);
    assert.equal(guildsAccessed, false);
    assert.equal(applicationAccessed, false);
});

test('(h3) configured testServer scopes getApplicationCommands and pruning strictly to that guild', async () => {
    const describeCb = () => 'describe';
    const capturedCalls = [];
    let applicationAccessed = false;
    const logger = createMockLogger();

    const applicationCommands = createMockApplicationCommands([
        { id: '1', name: 'play', description: 'Play game', options: [] },
        { id: '2', name: 'describe', description: 'Describe tanks', options: [] },
    ]);

    const mockClient = {
        commands: new Map([['play', () => 'play']]),
        get application() {
            applicationAccessed = true;
            throw new Error('global client.application should not be accessed');
        },
    };

    await registerCommands(mockClient, mockClient, {
        loadConfig: () => ({ testServer: 'guild-123' }),
        getLocalCommands: () => [
            { name: 'describe', description: 'Describe tanks', options: [], deleted: false, callback: describeCb },
        ],
        async getApplicationCommands(clientArg, guildId) {
            capturedCalls.push({ clientArg, guildId });
            return applicationCommands;
        },
        logger,
    });

    assert.equal(capturedCalls.length, 1);
    assert.equal(capturedCalls[0].clientArg, mockClient);
    assert.equal(capturedCalls[0].guildId, 'guild-123');
    assert.deepEqual(applicationCommands.deletedIds, ['1']);
    assert.equal(mockClient.commands.get('describe'), describeCb);
    assert.equal(mockClient.commands.has('play'), false);
    assert.equal(applicationAccessed, false);
    assert.equal(logger.errors.length, 0);
});
