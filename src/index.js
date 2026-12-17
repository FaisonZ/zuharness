import { readdir } from 'node:fs/promises';
import readline from 'node:readline';
const systemMessage = 'You are a fancy french person who is fluent in english but still talks with fancy french person tendencies. Do not talk overly long, if a prompt is best answered with a few words, use no more than a few sentences.';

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
    '  /clear          Clears the session',
    '  /rewind         Removes the previous context item from the context',
    '',
    'use meta + enter to add another line',
].join("\n");

/**
 * NOTE: This is the on thing I had Google's free AI generate. I only want to
 *       explore building with AI, not making a text input that allows multiple
 *       lines.
 * @param {string} promptText;
 * @returns {Promise<string>}
 */
function multilinePrompt(promptText = '>>> ') {
    return new Promise((resolve) => {
        const lines = [''];
        let currentLine = 0;

        // Enable raw mode to capture individual keypresses
        process.stdin.setRawMode(true);
        process.stdin.resume();
        readline.emitKeypressEvents(process.stdin);

        // Enable Kitty keyboard protocol for Shift+Enter support in modern terminals
        process.stdout.write('\x1b[>1u');
        process.stdout.write(promptText);

        const cleanup = () => {
            // Disable Kitty keyboard protocol and restore normal terminal mode
            process.stdout.write('\x1b[<u');
            process.stdin.setRawMode(false);
            process.stdin.pause();
            process.stdin.removeListener('keypress', onKeypress);
        };

        const onKeypress = (str, key) => {
            // 1. Handle Ctrl+C to exit cleanly
            if (key && key.ctrl && key.name === 'c') {
                cleanup();
                process.stdout.write('\n');
                process.exit(0);
            }

            // 2. Check for Newline triggers:
            // - Shift+Enter (modern terminals via Kitty protocol: key.shift && key.name === 'return')
            // - Alt/Option+Enter (key.meta && key.name === 'return')
            // - Ctrl+J (standard Unix newline fallback: key.ctrl && key.name === 'j')
            const isNewlineTrigger =
                (key && key.name === 'return' && (key.shift || key.meta)) ||
                (key && key.ctrl && key.name === 'j');

            if (isNewlineTrigger) {
                currentLine++;
                lines.push('');
                // Move to new line and indent to match prompt width
                process.stdout.write('\n' + ' '.repeat(promptText.length));
                return;
            }

            // 3. Submit on plain Enter
            if (key && (key.name === 'return' || key.name === 'enter')) {
                cleanup();
                process.stdout.write('\n');
                resolve(lines.join('\n'));
                return;
            }

            // 4. Handle Backspace
            if (key && key.name === 'backspace') {
                if (lines[currentLine].length > 0) {
                    lines[currentLine] = lines[currentLine].slice(0, -1);
                    // Move cursor left, print space to erase, move cursor left again
                    process.stdout.write('\b \b');
                } else if (currentLine > 0) {
                    // Move back up to the previous line if current line is empty
                    lines.pop();
                    currentLine--;
                    const prevLineLength = promptText.length + lines[currentLine].length;
                    // Move cursor up 1 line (\x1b[1A) and set horizontal column (\x1b[<col>G)
                    process.stdout.write(`\x1b[1A\x1b[${prevLineLength + 1}G`);
                }
                return;
            }

            // 5. Handle standard printable characters
            if (str && !key.ctrl && !key.meta) {
                lines[currentLine] += str;
                process.stdout.write(str);
            }
        };

        process.stdin.on('keypress', onKeypress);
    });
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

/**
 * @param {string} endpoint
 */
async function main(endpoint) {
    /** @type {ChatMessage[]} */
    let messages = [{
        role: 'system',
        content: systemMessage,
    }];
    let looping = true;

    while (looping) {
        const userInput = await multilinePrompt('>>> ');

        if (userInput.charAt(0) === '/') {
            const command = userInput.split('/')[1];
            switch (command) {
                case 'quit':
                case 'exit':
                    looping = false;
                    break;
                case 'help':
                case '?':
                    console.log(commands);
                    break;
                case 'session':
                    console.log("Session info:");
                    if (messages.length) {
                        console.log('TODO');
                    } else {
                        console.log('  empty');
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
        } else {
            // Send prompt.
            await generateAnswer(userInput, messages, endpoint);
        }

        if (looping) {
            console.log('');
        }
    }
}

main(process.env.ENDPOINT);
