import readline from 'node:readline';

const systemPrompt = [
    'You are an LLM that has memory. Your memory is below, in the form of a JSON array. Each element is a JSON object.',
    'Each object has two fields: prompt and response. The prompt field is a prompt you previously received. The response field is the response you generated for the prompt in the same object.',
    'Here is your memory:',
].join("\n");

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

/** @returns {Promise<string>} */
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
 * @param {SessionEntry[]} context
 * @param {string} endpoint
 */
async function generateAnswer(prompt, context, endpoint) {
    const systemPromptMemory = [
        '```JSON',
        JSON.stringify(context),
        '```',
    ].join("\n");

    const opts = {
        method: 'POST',
        headers: {
            'ContentType': 'application/json',
        },
        body: JSON.stringify({
            model: 'gemma4:e2b',
            system: `${systemPrompt}\n${systemPromptMemory}`,
            prompt,
            stream: false,
            keep_alive: '0',
        }),
    };
    console.log(opts);

    const res = await fetch(`${endpoint}/api/generate`, opts);

    const data = await res.json();

    console.log(data);
    context.push({
        prompt,
        response: data.response,
    });
    console.log(data.response);

    Promise.resolve();
}

/**
 * @typedef {Object} SessionEntry
 * @property {string} prompt
 * @property {string} response
 */

/**
 * @param {string} endpoint
 */
async function main(endpoint) {
    /** @type {SessionEntry[]} */
    let session = [];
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
                    if (session.length) {
                        session.forEach((s) => console.log(`PROMPT:\n${s.prompt}\nRESPONSE:\n${s.response}\n---`));
                    } else {
                        console.log('  empty');
                    }
                    break;
                case 'clear':
                    session = [];
                    console.log('Session cleared');
                    break;
                case 'rewind':
                    session = session.slice(0, -1);
                    console.log('Removing previous prompt from context');
                    break;
                default:
                    console.log('ERROR: Unknown command');
                    break;
            }
        } else {
            // Send prompt.
            await generateAnswer(userInput, session, endpoint);
        }

        if (looping) {
            console.log('');
        }
    }
}

main(process.env.ENDPOINT);
