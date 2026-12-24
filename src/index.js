import os from 'node:os';
import path from 'node:path';

import { getSessionIds, multilinePrompt, readFile, readJsonFile, saveJsonArray, stripMarkdownCodeBackticks, validateFullHtml, writeStringToFile } from './utils-from-ai.js';
import { runTrace, storage, withSpan } from './telemetry-from-ai.js';
import { setTimeout } from 'node:timers/promises';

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
    router: {
        model: 'qwen2.5:1.5b',
        options: {
            num_ctx: 2048,
            num_gpu: 0,
            num_predict: 64,
            temperature: 0,
            num_thread: 8,
        },
        body: {
            keep_alive: '10m',
            format: {
                type: 'object',
                properties: {
                    route: { type: 'string', enum: ['planner', 'coder'] },
                    filepath: { type: ['string', 'null'] },
                },
                required: ['route', 'filepath'],
            },
        },
        sendTools: false,
        systemMessage: [
            `You are a prompt router. Analyze the prompt and determine which agent it should route to.`,
            `If the prompt specifies a file, then include it as the filepath. Only extract actual file paths, not URLs or library names.`,
            `Otherwise, use the value of Active Filepath below.`,
            `If no filepath is specified in the prompt and Active Filepath is null, then set filepath to null.`,
            ``,
            `**Valid routes:**`,
            `* planner`,
            `  * For architecture, multi-step tasks, or general questions`,
            `* coder`,
            `  * For writing, editing and debugging code`,
            ``,
            `**Active Filepath**: null`,
        ].join("\n"),
    },
    planner: {
        model: 'qwen3.5:4b',
        options: {
            num_ctx: 8192,
        },
        sendTools: true,
        body: {
            keep_alive: '10m',
        },
        systemMessage: [
            'You are a planner and a delegator. You take time to understand what is being asked.',
            'You determine if something should be tackled in one go, or as smaller tasks.',
            'Do not talk overly long. If a prompt is best answered with a few words, then use no more than a few sentences.',
        ].join("\n"),
    },
    coder: {
        model: 'qwen2.5-coder:7b',
        options: {
            num_ctx: 6144,
        },
        sendTools: false,
        body: {
            keep_alive: '10m',
        },
        systemMessage: [
            'You are a web developer who prides himself in handcrafting html pages. You only style with tailwind classes, never write your own css!',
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
    french: {
        model: 'gemma4:e2b',
        options: {
            num_ctx: 8192,
        },
        sendTools: true,
        systemMessage: [
            'You are a fancy french person who is fluent in english but still talks with fancy french person tendencies.',
            'Do not talk overly long, if a prompt is best answered with a few words, use no more than a few sentences.'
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

export async function unloadAgent(role, endpoint) {
    const body = {
        model: MODELS[role].model,
        keep_alive: 0,
    };
    const opts = {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
    };

    const res = await fetch(`${endpoint}/api/chat`, opts);
    if (!res.ok) {
        throw new Error(`Failed to unload ${body.model}: ${res.status} ${res.statusText}`);
    }

    const response = await res.json();

    return Boolean(response.done && response.done_reason === 'unload');
}

export async function pollUnloadStatus(role, endpoint) {
    const maxAttempts = 20;
    const timeout = 100;
    const model = MODELS[role].model;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        await setTimeout(timeout);

        const res = await fetch(`${endpoint}/api/ps`);
        if (!res.ok) {
            throw new Error(`Failed to poll /api/ps: ${res.status} ${res.statusText}`);
        }

        const { models = [] } = await res.json();
        const isStillLoaded = models.some((m) => m.model === model);

        if (!isStillLoaded) {
            return { unloaded: true, attempts: attempt };
        }
    }

    return { unloaded: false, attempts: maxAttempts };
}

let lastLoadedGpuRole = '';

async function unloadModelMaybe(role, endpoint) {
    const targetModel = MODELS[role].model;

    return await withSpan(
        `ensure_gpu_ready ${targetModel}`,
        {
            'gen_ai.provider.name': 'ollama',
            'gen_ai.request.model': targetModel,
            'zuharness.llm_role': role,
        },
        async (span) => {
            if (!lastLoadedGpuRole) {
                span.attributes['zuharness.vram_action'] = 'cold_start';
                return true;
            }

            if (role === lastLoadedGpuRole) {
                span.attributes['zuharness.vram_action'] = 'warm';
                return true;
            }

            const lastLoadedGpuModel = MODELS[lastLoadedGpuRole].model;

            span.attributes['zuharness.vram_action'] = 'swap';
            span.attributes['zuharness.unload_model'] = lastLoadedGpuModel;

            const unloadSent = await withSpan(
                `unload_model ${lastLoadedGpuModel}`,
                {
                    'gen_ai.provider.name': 'ollama',
                    'gen_ai.request.model': lastLoadedGpuModel,
                    'zuharness.llm_role': lastLoadedGpuRole,
                },
                async () => unloadAgent(lastLoadedGpuRole, endpoint),
            );

            // Hopefully this doesn't happen.
            if (!unloadSent) {
                return false;
            }

            const { unloaded } = await withSpan(
                `wait_for_unload ${lastLoadedGpuModel}`,
                {
                    'gen_ai.provider.name': 'ollama',
                    'gen_ai.request.model': lastLoadedGpuModel,
                    'zuharness.llm_role': lastLoadedGpuRole,
                },
                async (pollSpan) => {
                    const results = await pollUnloadStatus(lastLoadedGpuRole, endpoint);

                    pollSpan.attributes['zuharness.poll_attempts'] = results.attempts;
                    pollSpan.attributes['zuharness.unloaded'] = results.unloaded;

                    return results;
                },
            );

            return unloaded;
        }
    );
}

async function sendMessages(role, messages, endpoint, options = {}) {
    return await withSpan(
        `chat ${MODELS[role].model}`,
        {
            'gen_ai.operation.name': 'chat',
            'gen_ai.provider.name': 'ollama',
            'gen_ai.request.model': MODELS[role].model,
            'zuharness.llm_role': role,
            ...(options.spanAttributes || {}),
        },
        async (span) => {
            const body = {
                model: MODELS[role].model,
                messages,
                stream: false,
                keep_alive: '0',
                options: MODELS[role].options || {},
                ...(MODELS[role].body || {}),
            };

            if (MODELS[role].sendTools) {
                body.tools = tools;
            }

            Object.assign(body.options, options.modelOptions);
            console.log(body.options);

            const opts = {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify(body),
            };

            console.log(opts);

            if (role !== 'router') {
                const ready = await unloadModelMaybe(role, endpoint);
                if (!ready) {
                    throw new Error(`GPU VRAM not ready for ${role}: failed to unload ${lastLoadedGpuRole}`);
                }
            }

            const res = await fetch(`${endpoint}/api/chat`, opts);

            if (!res.ok) {
                throw new Error(`Ollama HTTP ${res.status}: ${await res.text()}`);
            }

            if (role !== 'router') {
                lastLoadedGpuRole = role;
            }

            const data = await res.json();

            // NOTE: All this telemetry code was written by AI.
            //       But I worked with AI and understand the code.
            //       I just couldn't be asked to write it myself when I want to write AI code.

            // Extract raw counts & convert nanoseconds -> milliseconds
            const inputTokens = data.prompt_eval_count ?? 0;
            const cachedTokens = data.prompt_eval_cached_count ?? 0;
            const uncachedTokens = Math.max(0, inputTokens - cachedTokens);
            const outputTokens = data.eval_count ?? 0;

            const totalMs = (data.total_duration ?? 0) / 1e6;
            const loadMs = (data.load_duration ?? 0) / 1e6;
            const promptEvalMs = (data.prompt_eval_duration ?? 0) / 1e6;
            const evalMs = (data.eval_duration ?? 0) / 1e6;

            // Populate span attributes
            Object.assign(span.attributes, {
                // Standard OTel GenAI Request & Response
                'gen_ai.response.model': data.model,
                'gen_ai.response.finish_reasons': data.done_reason ? [data.done_reason] : [],
                'gen_ai.output.type': body.format ? 'json' : 'text',
                ...(body.options.temperature !== undefined && { 'gen_ai.request.temperature': body.options.temperature }),
                ...(body.options.seed !== undefined && { 'gen_ai.request.seed': body.options.seed }),
                ...(body.options.num_predict !== undefined && { 'gen_ai.request.max_tokens': body.options.num_predict }),

                // Standard OTel Token Usage
                'gen_ai.usage.input_tokens': inputTokens,
                'gen_ai.usage.cache_read.input_tokens': cachedTokens,
                'gen_ai.usage.output_tokens': outputTokens,

                // Ollama Breakdown & Speeds
                'ollama.total_duration_ms': Math.round(totalMs),
                'ollama.load_duration_ms': Math.round(loadMs),
                'ollama.prompt_eval_duration_ms': Math.round(promptEvalMs),
                'ollama.eval_duration_ms': Math.round(evalMs),
                'ollama.overhead_duration_ms': Math.max(0, Math.round(totalMs - (loadMs + promptEvalMs + evalMs))),
                'ollama.tokens_per_second': evalMs > 0 ? +(outputTokens / (evalMs / 1000)).toFixed(1) : 0,
                'ollama.prompt_tokens_per_second': promptEvalMs > 0 ? +(uncachedTokens / (promptEvalMs / 1000)).toFixed(1) : 0,
                ...(body.options.num_ctx !== undefined && { 'ollama.num_ctx': body.options.num_ctx }),

                // Harness Diagnostics
                'zuharness.tool_calls_requested': data.message?.tool_calls?.length ?? 0,
                'zuharness.has_thinking': Boolean(data.message?.thinking),
            });

            // Tally rollups onto the root span (handle_prompt / execute_command)
            const ctx = storage.getStore();
            if (ctx?.rootSpan?.attributes) {
                const rootAttrs = ctx.rootSpan.attributes;
                rootAttrs['ollama.llm_call_count'] = (rootAttrs['ollama.llm_call_count'] ?? 0) + 1;
                rootAttrs['ollama.total_load_duration_ms'] = Math.round((rootAttrs['ollama.total_load_duration_ms'] ?? 0) + loadMs);
                rootAttrs['gen_ai.usage.input_tokens'] = (rootAttrs['gen_ai.usage.input_tokens'] ?? 0) + inputTokens;
                rootAttrs['gen_ai.usage.cache_read.input_tokens'] = (rootAttrs['gen_ai.usage.cache_read.input_tokens'] ?? 0) + cachedTokens;
                rootAttrs['gen_ai.usage.output_tokens'] = (rootAttrs['gen_ai.usage.output_tokens'] ?? 0) + outputTokens;
            }

            return data.message;
        }
    );
}

async function handleToolCalls(messages, endpoint, options) {
    const lastMessage = messages[messages.length - 1];

    if (!lastMessage.tool_calls) {
        return;
    }

    for (const toolCall of lastMessage.tool_calls) {
        const toolName = toolCall.function.name;

        await withSpan(
            `execute_tool ${toolName}`,
            {
                'gen_ai.operation.name': 'execute_tool',
                'gen_ai.tool.name': toolName,
                'gen_ai.tool.type': 'function',
                'zuharness.synthetic_confirmation': false,
                ...(toolCall.id && { 'gen_ai.tool.call.id': toolCall.id }),
                ...(options.spanAttributes || {}),
            },
            async (toolSpan) => {
                if (toolName === 'pwd') {
                    messages.push({
                        role: 'tool',
                        tool_call_id: toolCall.id,
                        tool_name: 'pwd',
                        content: process.cwd(),
                    });
                    toolSpan.attributes['zuharness.tool_success'] = true;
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
                        toolSpan.attributes['zuharness.tool_success'] = true;
                    } catch (e) {
                        messages.push({
                            role: 'tool',
                            tool_call_id: toolCall.id,
                            tool_name: 'save_to_file',
                            content: `Error saving file: ${e.message}`,
                        });
                        toolSpan.attributes['zuharness.tool_success'] = false;
                    }
                } else if (toolName === 'generate_html_save_to_file') {
                    const {
                        filepath,
                        prompt,
                    } = toolCall.function.arguments;
                    const [response, ok] = await startPromptLoop(prompt, endpoint, 'coder', [], {
                        maxErrors: 3,
                        validateCB: async (r, messages) => {
                            const { valid, errors } = await validateFullHtml(stripMarkdownCodeBackticks(r));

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
                        },
                        ...options
                    });

                    if (!ok) {
                        messages.push({
                            role: 'tool',
                            tool_call_id: toolCall.id,
                            tool_name: 'generate_html_save_to_file',
                            content: `Error generating html`,
                        });
                        toolSpan.attributes['zuharness.tool_success'] = false;
                        return;
                    }

                    console.log('WebDev Response:');
                    console.log(response);

                    // TODO - validate the html, and start a new prompt loop if invalid
                    try {
                        await writeStringToFile(filepath, stripMarkdownCodeBackticks(response), process.cwd());
                        messages.push({
                            role: 'tool',
                            tool_call_id: toolCall.id,
                            tool_name: 'generate_html_save_to_file',
                            content: 'html generated and saved to file!',
                        });
                        toolSpan.attributes['zuharness.tool_success'] = true;
                    } catch (e) {
                        messages.push({
                            role: 'tool',
                            tool_call_id: toolCall.id,
                            tool_name: 'generate_html_save_to_file',
                            content: `Error saving html: ${e.message}`,
                        });
                        toolSpan.attributes['zuharness.tool_success'] = false;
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

                    const [response, ok] = await startPromptLoop(fullPrompt, endpoint, 'coder', [], {
                        maxErrors: 3,
                        validateCB: async (r, messages) => {
                            const { valid, errors } = await validateFullHtml(stripMarkdownCodeBackticks(r));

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
                        },
                        ...options,
                    });

                    if (!ok) {
                        messages.push({
                            role: 'tool',
                            tool_call_id: toolCall.id,
                            tool_name: 'update_html_file',
                            content: `Error generating html`,
                        });
                        toolSpan.attributes['zuharness.tool_success'] = false;
                        return;
                    }

                    console.log('WebDev Response:');
                    console.log(response);

                    // TODO - validate the html, and start a new prompt loop if invalid
                    try {
                        await writeStringToFile(filepath, stripMarkdownCodeBackticks(response), process.cwd());
                        messages.push({
                            role: 'tool',
                            tool_call_id: toolCall.id,
                            tool_name: 'update_html_file',
                            content: 'html generated and saved to file!',
                        });
                        toolSpan.attributes['zuharness.tool_success'] = true;
                    } catch (e) {
                        messages.push({
                            role: 'tool',
                            tool_call_id: toolCall.id,
                            tool_name: 'update_html_file',
                            content: `Error saving html: ${e.message}`,
                        });
                        toolSpan.attributes['zuharness.tool_success'] = false;
                    }
                }
            },
        );
    }
}

/**
 * @param {string} prompt
 * @param {string} endpoint
 */
async function startPromptLoop(prompt, endpoint, role, messages, options) {
    return await withSpan(
        `invoke_agent ${role}`,
        {
            'gen_ai.operation.name': 'invoke_agent',
            'gen_ai.agent.name': role,
            'gen_ai.provider.name': 'ollama',
            'gen_ai.request.model': MODELS[role].model,
            'zuharness.max_cycles': 5,
            ...(options.spanAttributes || {}),
        },
        async (agentSpan) => {
            if (!prompt) {
                return ['', true];
            }

            if (!(role in MODELS)) {
                return ['Invalid model', false];
            }

            if (messages.length === 0) {
                messages.push({
                    role: 'system',
                    content: MODELS[role].systemMessage,
                });
            }

            const {
                maxErrors = 5,
                validateCB = null,
            } = options;

            let cycles = 0;
            const toolsInvoked = [];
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
                cycles++;
                const message = await sendMessages(role, messages, endpoint, options);

                switch (message.role) {
                    case 'system':
                    case 'user':
                        // Shouldn't happen, we only send system and user messages.
                        break;
                    case 'assistant':
                        if (message.tool_calls && message.tool_calls.length) {
                            toolsInvoked.push(...(message.tool_calls.map((t) => t.function.name)));
                            messages.push({
                                role: message.role,
                                content: message.content,
                                tool_calls: message.tool_calls,
                            });
                            // Handle tool call.
                            await handleToolCalls(messages, endpoint, options);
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

            Object.assign(agentSpan.attributes, {
                'zuharness.loop_cycles': cycles,
                'zuharness.tools_invoked': toolsInvoked,
                'zuharness.stop_reason': 'completed',
            });
            return [response, ok];
        }
    );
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

async function handleSlashCommand(command, args, model, messages, options) {
    return runTrace(
        `execute_command /${command}`,
        {
            'zuharness.input_type': 'command',
            'zuharness.command_name': `/${command}`,
            'zuharness.command_args': args,
            ...(options.spanAttributes || {}),
        },
        async () => {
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
    );
}

async function routePrompt(prompt, messages, endpoint, options) {
    return await withSpan(
        `invoke_agent router`,
        {
            'gen_ai.operation.name': 'invoke_agent',
            'gen_ai.agent.name': 'router',
            'gen_ai.provider.name': 'ollama',
            'gen_ai.request.model': MODELS.router.model,
            ...(options.spanAttributes || {}),
        },
        async (agentSpan) => {
            if (!prompt) {
                return { route: '', filepath: '', error: 'No prompt' };
            }

            if (messages.length === 0) {
                messages.push({
                    role: 'system',
                    content: MODELS.router.systemMessage,
                });
            }

            let response = { route: '', filepath: '', error: 'No response' };

            // The loop starts with a user prompt.
            messages.push({
                role: 'user',
                content: prompt,
            });

            const message = await sendMessages('router', messages, endpoint, options);

            switch (message.role) {
                case 'system':
                case 'user':
                    // Shouldn't happen, we only send system and user messages.
                    break;
                case 'assistant':
                    console.log(message);
                    // This is a response to the user and ends the loop.
                    messages.push({
                        role: message.role,
                        content: message.content,
                    });

                    response = JSON.parse(message.content);
                    response.error = '';
                    break;
                default:
                    break;
            }

            Object.assign(agentSpan.attributes, {
                'zuharness.route_selection': response.route || 'invalid',
                'zuharness.has_filepath': !!response.filepath,
            });

            return response;
        }
    );
}

/**
 * @param {string} endpoint
 * @param {string} model
 * @param {object} options
 */
export async function harnessMain(endpoint, model = 'planner', options = {}) {
    if (!(model in MODELS)) {
        throw new Error('Invalid model');
    }

    const {
        getUserPrompt = multilinePrompt,
    } = options;

    let running = true;
    /** @type {ChatMessage[]} */
    const routeMessages = [];
    /** @type {ChatMessage[]} */
    const messages = [];

    while (running) {
        const userInput = await getUserPrompt('>>> ');

        if (userInput.charAt(0) === '/') {
            const commandLine = userInput.split('/')[1];
            const [command, ...args] = commandLine.split(' ');
            running = await handleSlashCommand(command, args, model, messages, options);
        } else {
            // Send prompt.
            const [response] = await runTrace(
                'handle_prompt',
                {
                    'zuharness.input_type': 'prompt',
                    ...(options.spanAttributes || {}),
                },
                async () => {
                    // Determine Routing.
                    const { route, filepath, error } = await routePrompt(userInput, routeMessages, endpoint, options);
                    console.log({ route, filepath, error });

                    if (route === 'planner') {
                        return await startPromptLoop(userInput, endpoint, 'planner', messages, options);
                    } else {
                        console.log(`Didn't do coder yet`);
                    }
                },
            );
            console.log(response);
        }

        if (running) {
            console.log('');
        }
    }
}

const currentFile = import.meta.filename;
const entryFile = path.resolve(process.argv[1]);
const isMain = currentFile === entryFile;

if (isMain) {
    const [model] = process.argv.slice(2);
    await harnessMain(process.env.ENDPOINT, model);
}

