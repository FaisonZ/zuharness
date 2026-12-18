import { readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getSessionIds, multilinePrompt, readJsonFile, saveJsonArray } from './utils-from-ai.js';

const systemMessage = [
    'You are a fancy french person who is fluent in english but still talks with fancy french person tendencies.',
    'Do not talk overly long, if a prompt is best answered with a few words, use no more than a few sentences.'
].join("\n");

const appDataPath = path.join(os.homedir(), '.local', 'share', 'zuharness');
const sessionsPath = path.join(appDataPath, 'sessions');

/** @type {ChatMessage[]} */
let messages = [{
    role: 'system',
    content: systemMessage,
}];

/**
 * @param {string} id
 */
function getSessionPathFromId(id) {
    return path.join(sessionsPath, `session-${id}.json`);
}

/**
 * @param {string} id
 * @param {ChatMessage[]} messages
 */
async function saveSession(id, messages) {
    const sessionPath = getSessionPathFromId(id);
    saveJsonArray(sessionPath, messages);
}

/** @type {ChatTool[]} */
const tools = [
    {
        type: 'function',
        function: {
            name: 'pwd',
            description: 'This gets the path of the current working directory. Use this tool if you ever need to determine the current working directory.',
            parameters: {},
        },
    },
    {
        type: 'function',
        function: {
            name: 'ls',
            description: 'This gets a list of all things inside the current directory. Each item is listed, separated by a comma.',
            parameters: {},
        },
    },
];

const commands = [
    'Available Commands:',
    '  /exit, /quit    Exit',
    '  /?, /help       Show available harness commands',
    '  /session        Shows the full session',
    '  /sessions       Shows the list of saved sessions',
    '  /resume [id]    Resumes the specified session',
    '  /save [id]      Saves the current session as the specified id',
    '  /clear          Clears the session',
    '  /rewind         Removes the previous context item from the context',
    '',
    'use meta + enter to add another line',
].join("\n");

async function sendMessages(model, sendTools, messages, endpoint) {
    const body = {
        model,
        messages,
        stream: false,
        keep_alive: '0',
    };

    if (sendTools) {
        body.tools = tools;
    }

    const opts = {
        method: 'POST',
        headers: {
            'ContentType': 'application/json',
        },
        body: JSON.stringify(body),
    };

    console.log(opts);

    const res = await fetch(`${endpoint}/api/chat`, opts);

    const data = await res.json();

    return data.message;
}

async function handleToolCalls(messages, endpoint) {
    const lastMessage = messages[messages.length - 1];

    if (!lastMessage.tool_calls) {
        return;
    }

    for (const toolCall of lastMessage.tool_calls) {
        switch (toolCall.function.name){
        case 'pwd':
            const toolMessage = {
                role: 'tool',
                tool_call_id: toolCall.id,
                tool_name: 'pwd',
                content: process.cwd(),
            };
            messages.push(toolMessage);
            break;
        }
    }
}

/**
 * @param {string} prompt
 * @param {string} endpoint
 */
async function startPromptLoop(prompt, endpoint) {
    // Maybe have to return something else.
    if (!prompt) {
        return;
    }

    let looping = true;

    // The loop starts with a user prompt.
    messages.push({
        role: 'user',
        content: prompt,
    });

    while (looping) {
        const message = await sendMessages('gemma4:e2b', true, messages, endpoint);

        switch (message.role) {
            case 'system':
            case 'user':
                // Shouldn't happen, we only send system and user messages.
                break;
            case 'assistant':
                if (message.tool_calls && message.tool_calls.length) {
                    messages.push({
                        role: message.role,
                        content: message.content,
                        tool_calls: message.tool_calls,
                    });
                    // Handle tool call.
                    await handleToolCalls(messages, endpoint);
                } else {
                    // This is a response to the user and ends the loop.
                    messages.push({
                        role: message.role,
                        content: message.content,
                    });
                    looping = false;
                    console.log(message.content);
                }
                break;
            default:
                break;
        }
    }
}

/**
 * @param {string} prompt
 * @param {ChatMessage[]} messages
 * @param {string} endpoint
 */
async function generateAnswer(prompt, messages, endpoint) {
    if (prompt) {
        messages.push({
            role: 'user',
            content: prompt,
        });
    }

    const opts = {
        method: 'POST',
        headers: {
            'ContentType': 'application/json',
        },
        body: JSON.stringify({
            model: 'gemma4:e2b',
            messages,
            stream: false,
            keep_alive: '0',
            tools,
        }),
    };
    console.log(opts);

    const res = await fetch(`${endpoint}/api/chat`, opts);

    const data = await res.json();

    console.log(data);
    const {
        role,
        content,
        tool_calls = [],
    } = data.message;

    if (tool_calls.length) {
        messages.push({
            role,
            content,
            tool_calls,
        });

        console.log(tool_calls);
        switch (tool_calls[0].function.name) {
            case 'pwd':
                messages.push({
                    role: 'tool',
                    tool_call_id: tool_calls[0].id,
                    tool_name: 'pwd',
                    content: process.cwd(),
                });
                break;
            case 'ls':
                messages.push({
                    role: 'tool',
                    tool_call_id: tool_calls[0].id,
                    tool_name: 'ls',
                    content: (await readdir(process.cwd())).join(', '),
                });
                break;
        }
        await generateAnswer(null, messages, endpoint);
    } else {
        messages.push({
            role,
            content,
        });

        console.log(content);
    }

    Promise.resolve();
}

/**
 * @typedef {Object} SessionEntry
 * @property {string} prompt
 * @property {string} response
 */

/** @typedef {'system'|'user'|'assistant'|'tool'} ChatMessageRole */

/**
 * @typedef {Object}   ChatToolFunction
 * @property {string}  name
 * @property {Object}  parameters
 * @property {string?} description
 */

/**
 * @typedef {Object}            ChatTool
 * @property {'function'}       type
 * @property {ChatToolFunction} function
 */

/**
 * @typedef {Object}           ChatMessage
 * @property {ChatMessageRole} role
 * @property {string}          content
 * @property {string[]?}       images
 * @property {ChatTool[]?}     tool_calls
 */

async function handleSlashCommand(command, args) {
    let running = true;

    switch (command) {
        case 'quit':
        case 'exit':
            running = false;
            break;
        case 'help':
        case '?':
            console.log(commands);
            break;
        case 'sessions':
            const sessionIds = await getSessionIds(sessionsPath);
            console.log(`Session Ids:\n${sessionIds.join("\n")}`);
            break;
        case 'session':
            console.log("Session info:");
            if (messages.length) {
                console.log('TODO');
            } else {
                console.log('  empty');
            }
            break;
        case 'save':
            if (args.length !== 1) {
                console.log('must specify a session id (you make it up, but try not to overwrite one found in /sessions)');
            } else {
                await saveJsonArray(getSessionPathFromId(args[0]), messages);
                console.log(`saved session ${args[0]}`);
            }
            break;
        case 'resume':
            if (args.length !== 1) {
                console.log('Must specify the session id to resume (try using /sessions first)');
            } else {
                let msgs = await readJsonFile(getSessionPathFromId(args[0]));
                messages = [...msgs];
                console.log(`resuming session ${args[0]}`);
            }
            break;
        case 'clear':
            messages = [{
                role: 'system',
                content: systemMessage,
            }];
            console.log('Session cleared');
            break;
        case 'rewind':
            console.log('TODO');
            break;
        default:
            console.log('ERROR: Unknown command');
            break;
    }

    return running;
}

/**
 * @param {string} endpoint
 */
async function main(endpoint) {
    let running = true;

    while (running) {
        const userInput = await multilinePrompt('>>> ');

        if (userInput.charAt(0) === '/') {
            const commandLine = userInput.split('/')[1];
            const [command, ...args] = commandLine.split(' ');
            console.log({ command, args });
            running = await handleSlashCommand(command, args);
        } else {
            // Send prompt.
            // await generateAnswer(userInput, messages, endpoint);
            await startPromptLoop(userInput, endpoint);
        }

        if (running) {
            console.log('');
        }
    }
}

main(process.env.ENDPOINT);
