'use strict';

const getLocalCommands = require('../../utils/getLocalCommands');
const getApplicationCommands = require('../../utils/getApplicationCommands');
const areCommandsDifferent = require('../../utils/areCommandsDifferent');

async function syncApplicationCommands({
    client,
    localCommands,
    applicationCommands,
    areCommandsDifferent: compareCommands = areCommandsDifferent,
    logger = console,
}) {
    if (!Array.isArray(localCommands) || localCommands.length === 0) {
        logger.warn('No local commands discovered; skipping slash command sync and pruning.');
        return;
    }

    const remoteCommands = applicationCommands?.cache
        ? [...applicationCommands.cache.values()]
        : [];
    const remoteByName = new Map(
        remoteCommands.map((remoteCommand) => [remoteCommand.name, remoteCommand])
    );
    const activeLocalCommandNames = new Set();

    for (const localCommand of localCommands) {
        const { name, description, options, deleted, callback } = localCommand;

        if (deleted) {
            client.commands.delete(name);
            continue;
        }

        activeLocalCommandNames.add(name);
        const existingCommand = remoteByName.get(name);

        if (existingCommand) {
            client.commands.set(name, callback);

            try {
                if (compareCommands(existingCommand, localCommand)) {
                    await applicationCommands.edit(existingCommand.id, {
                        description,
                        options,
                    });
                    logger.log(`Updated Command ${name}`);
                }
            } catch (error) {
                logger.error(`Failed to update command "${name}" (ID: ${existingCommand.id}):`, error);
            }
        } else {
            try {
                await applicationCommands.create({
                    name,
                    description,
                    options,
                });
                client.commands.set(name, callback);
                logger.log(`Command ${name} Registered`);
            } catch (error) {
                logger.error(`Failed to register command "${name}":`, error);
            }
        }
    }

    for (const remoteCommand of remoteCommands) {
        if (!activeLocalCommandNames.has(remoteCommand.name)) {
            client.commands.delete(remoteCommand.name);

            try {
                await applicationCommands.delete(remoteCommand.id);
                logger.log(`Deleted Command ${remoteCommand.name}`);
            } catch (error) {
                logger.error(`Failed to delete stale command "${remoteCommand.name}" (ID: ${remoteCommand.id}):`, error);
            }
        }
    }
}

async function registerCommands(client, c, dependencies = {}) {
    const deps = dependencies && typeof dependencies === 'object' ? dependencies : {};
    const loadConfig = deps.loadConfig || (() => require('../../../config.json'));
    const loadLocalCommands = deps.getLocalCommands || getLocalCommands;
    const loadApplicationCommands = deps.getApplicationCommands || getApplicationCommands;
    const compareCommands = deps.areCommandsDifferent || areCommandsDifferent;
    const logger = deps.logger || console;

    try {
        const config = loadConfig();
        if (!config || typeof config !== 'object') {
            throw new Error('Invalid config.json: expected a configuration object');
        }

        const { testServer } = config;
        const localCommands = loadLocalCommands([]);
        const applicationCommands = await loadApplicationCommands(client, testServer);

        await syncApplicationCommands({
            client,
            localCommands,
            applicationCommands,
            areCommandsDifferent: compareCommands,
            logger,
        });
    } catch (error) {
        logger.error('Failed to synchronize slash commands:', error);
    }
}

registerCommands.syncApplicationCommands = syncApplicationCommands;

module.exports = registerCommands;
