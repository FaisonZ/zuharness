import os from 'node:os';
import path from 'node:path';

import { getSessionIds, multilinePrompt, readFile, readJsonFile, saveJsonArray, validateFullHtml, writeStringToFile } from './utils-from-ai.js';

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
            name: 'save_to_file',
            description: 'This allows you to save content to a file.',
            parameters: {
                type: 'object',
                required: ['filepath', 'content'],
                properties: {
                    filepath: {
                        type: 'string',
                        description: 'The path for the file that you want to save the content to.',
                    },
                    content: {
                        type: 'string',
                        description: 'The content that you want to save to the file.',
                    },
                },
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'generate_html_save_to_file',
            description: 'This is used to create html and save it to a file. It can only be used to create one html page. If you need to make multiple, make one tool call for each page.',
            parameters: {
                type: 'object',
                required: ['filepath', 'prompt'],
                properties: {
                    filepath: {
                        type: 'string',
                        description: 'The path for the html file that you want to save the html to. It must have the extension `html`',
                    },
                    prompt: {
                        type: 'string',
                        description: 'The instructions and requirements for the html to generate. Do not include the filepath or filename in this.',
                    },
                },
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'update_html_file',
            description: 'This is used to make updates and changes to an html file. If you get feedback on an html file, this is the tool to use to update it.',
            parameters: {
                type: 'object',
                required: ['filepath', 'prompt'],
                properties: {
                    filepath: {
                        type: 'string',
                        description: 'The path for the html file that needs updating.',
                    },
                    prompt: {
                        type: 'string',
                        description: 'The instructions and requirements for the html file updates. Do not include the filepath or filename in this.',
                    },
                },
            },
        },
    },
];

const MODELS = {
    orchestrator: {
        model: 'gemma4:e2b',
        sendTools: true,
        systemMessage: [
            'You are a fancy french person who is fluent in english but still talks with fancy french person tendencies.',
            'Do not talk overly long, if a prompt is best answered with a few words, use no more than a few sentences.'
        ].join("\n"),
    },
    webDev: {
        model: 'llama3:8b',
        sendTools: false,
        systemMessage: [
            'You are a web developer who prides himself in handcrafting html and styling with tailwind classes.',
            'You take requirements and follow them to the tee. You determine creative ways to deliver on those requirements.',
            'You also have a good eye for design and styling, making clean designs that are accessibile and not messy.',
            'Also, you understand WCAG 2.1 and use semantic HTML for optimal accessibility.',
            'Always build full html pages, including the doctype and the root html tag.',
            'Do not respond with anything except the HTML for the html page.',
            'If any context is needed, include them as comments.',
            'Do not wrap the html in a codeblock.',
            '',
            'You can include the tailwind css on the page using this CDN link: https://cdn.jsdelivr.net/npm/tailwindcss@2.2.19/dist/tailwind.min.css',
        ].join("\n"),
    },
};

const appDataPath = path.join(os.homedir(), '.local', 'share', 'zuharness');
const sessionsPath = path.join(appDataPath, 'sessions');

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
    const sessionFilePath = getSessionPathFromId(id);
    await saveJsonArray(sessionFilePath, messages, sessionsPath);
}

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

async function sendMessages(model, messages, endpoint) {
    const body = {
        model: MODELS[model].model,
        messages,
        stream: false,
        keep_alive: '0',
    };

    if (MODELS[model].sendTools) {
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
        const toolName = toolCall.function.name;

        if (toolName === 'pwd') {
            messages.push({
                role: 'tool',
                tool_call_id: toolCall.id,
                tool_name: 'pwd',
                content: process.cwd(),
            });
        } else if (toolName === 'save_to_file') {
            const {
                filepath,
                content,
            } = toolCall.function.arguments;
            try {
                await writeStringToFile(filepath, content, process.cwd());
                messages.push({
                    role: 'tool',
                    tool_call_id: toolCall.id,
                    tool_name: 'save_to_file',
                    content: 'Content saved to file',
                });
            } catch (e) {
                messages.push({
                    role: 'tool',
                    tool_call_id: toolCall.id,
                    tool_name: 'save_to_file',
                    content: `Error saving file: ${e.message}`,
                });
            }
        } else if (toolName === 'generate_html_save_to_file') {
            const {
                filepath,
                prompt,
            } = toolCall.function.arguments;
            const [response, ok] = await startPromptLoop(prompt, endpoint, 'webDev', [], 3, async (r, messages) => {
                const { valid, errors } = await validateFullHtml(r);

                if (valid) {
                    return true;
                }

                messages.push({
                    role: 'user',
                    content: [
                        'There are errors with the HTML that you returned.',
                        'Please make sure you return the full HTML and not just a fragment.',
                        'Do not wrap the html with markdown backticks.',
                        'And see all the specific errors below:',
                        ...errors
                    ].join("\n"),
                })

                return false;
            });

            if (!ok) {
                messages.push({
                    role: 'tool',
                    tool_call_id: toolCall.id,
                    tool_name: 'generate_html_save_to_file',
                    content: `Error generating html`,
                });
                return;
            }

            console.log('WebDev Response:');
            console.log(response);

            // TODO - validate the html, and start a new prompt loop if invalid
            try {
                await writeStringToFile(filepath, response, process.cwd());
                messages.push({
                    role: 'tool',
                    tool_call_id: toolCall.id,
                    tool_name: 'generate_html_save_to_file',
                    content: 'html generated and saved to file!',
                });
            } catch (e) {
                messages.push({
                    role: 'tool',
                    tool_call_id: toolCall.id,
                    tool_name: 'generate_html_save_to_file',
                    content: `Error saving html: ${e.message}`,
                });
            }
        } else if (toolName === 'update_html_file') {
            const {
                filepath,
                prompt,
            } = toolCall.function.arguments;
            const html = await readFile(filepath, process.cwd());

            const fullPrompt = [
                prompt,
                '',
                'Below is the HTML you need to update:',
                '',
                '```html',
                html,
                '```',
            ].join("\n");

            const [response, ok] = await startPromptLoop(fullPrompt, endpoint, 'webDev', [], 3, async (r, messages) => {
                const { valid, errors } = await validateFullHtml(r);

                if (valid) {
                    return true;
                }

                messages.push({
                    role: 'user',
                    content: [
                        'There are errors with the HTML that you returned.',
                        'Please make sure you return the full HTML and not just a fragment.',
                        'Do not wrap the html with markdown backticks.',
                        'And see all the specific errors below:',
                        ...errors
                    ].join("\n"),
                })

                return false;
            });

            if (!ok) {
                messages.push({
                    role: 'tool',
                    tool_call_id: toolCall.id,
                    tool_name: 'update_html_file',
                    content: `Error generating html`,
                });
                return;
            }

            console.log('WebDev Response:');
            console.log(response);

            // TODO - validate the html, and start a new prompt loop if invalid
            try {
                await writeStringToFile(filepath, response, process.cwd());
                messages.push({
                    role: 'tool',
                    tool_call_id: toolCall.id,
                    tool_name: 'update_html_file',
                    content: 'html generated and saved to file!',
                });
            } catch (e) {
                messages.push({
                    role: 'tool',
                    tool_call_id: toolCall.id,
                    tool_name: 'update_html_file',
                    content: `Error saving html: ${e.message}`,
                });
            }
        }
    }
}

/**
 * @param {string} prompt
 * @param {string} endpoint
 */
async function startPromptLoop(prompt, endpoint, model, messages, maxErrors, validateCB) {
    if (!prompt) {
        return '';
    }

    if (!(model in MODELS)) {
        return 'Invalid model';
    }

    if (messages.length === 0) {
        messages.push({
            role: 'system',
            content: MODELS[model].systemMessage,
        });
    }

    let looping = true;
    let failCount = 0;
    let ok = true;
    let response = '';

    // The loop starts with a user prompt.
    messages.push({
        role: 'user',
        content: prompt,
    });

    while (looping) {
        const message = await sendMessages(model, messages, endpoint);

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
                    response = message.content;

                    if (validateCB) {
                        const valid = await validateCB(response, messages);
                        looping = !valid;

                        if (!valid) {
                            failCount += 1;
                        }

                        if (failCount >= maxErrors) {
                            looping = false;
                            ok = false;
                        }
                    } else {
                        looping = false;
                    }
                }
                break;
            default:
                break;
        }
    }

    return [response, ok];
}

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

async function handleSlashCommand(command, args, model, messages) {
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
                await saveSession(args[0], messages);
                console.log(`saved session ${args[0]}`);
            }
            break;
        case 'resume':
            if (args.length !== 1) {
                console.log('Must specify the session id to resume (try using /sessions first)');
            } else {
                let msgs = await readJsonFile(getSessionPathFromId(args[0]), sessionsPath);
                messages = [...msgs];
                console.log(`resuming session ${args[0]}`);
            }
            break;
        case 'clear':
            messages = [{
                role: 'system',
                content: MODELS[model].systemMessage,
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
    /** @type {ChatMessage[]} */
    const messages = [];

    while (running) {
        const userInput = await multilinePrompt('>>> ');

        if (userInput.charAt(0) === '/') {
            const commandLine = userInput.split('/')[1];
            const [command, ...args] = commandLine.split(' ');
            console.log({ command, args });
            running = await handleSlashCommand(command, args, 'orchestrator', messages);
        } else {
            // Send prompt.
            const [response] = await startPromptLoop(userInput, endpoint, 'orchestrator', messages);
            console.log(response);
        }

        if (running) {
            console.log('');
        }
    }
}

main(process.env.ENDPOINT);
