import readline from 'node:readline';
import fs from 'node:fs/promises';
import path from 'node:path';
import { HtmlValidate } from "html-validate";

/**
 * Checks whether a file path is located strictly inside a given directory path
 * (either directly inside or in a nested subdirectory).
 * @param {string} filePath - The file path to check
 * @param {string} dirPath - The allowed parent directory path
 * @returns {boolean} True if filePath is inside dirPath, false otherwise
 */
export function isFileInDirectory(filePath, dirPath) {
    const resolvedDir = path.resolve(dirPath);
    const resolvedFile = path.resolve(filePath);
    const relative = path.relative(resolvedDir, resolvedFile);

    return (
        relative !== '' &&
        !relative.startsWith('..') &&
        !path.isAbsolute(relative)
    );
}

/**
 * NOTE: This is the on thing I had Google's free AI generate. I only want to
 *       explore building with AI, not making a text input that allows multiple
 *       lines.
 * @param {string} promptText;
 * @returns {Promise<string>}
 */
export function multilinePrompt(promptText = '>>> ') {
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
 * Reads a directory and extracts all <id> values from files matching "session-<id>.json".
 * @param {string} dirPath - The path to the directory containing session files
 * @returns {Promise<string[]>} An array of extracted session IDs
 */
export async function getSessionIds(dirPath) {
    let entries;
    try {
        // withFileTypes lets us ignore subdirectories that might match the naming pattern
        entries = await fs.readdir(dirPath, { withFileTypes: true });
    } catch (error) {
        // Return an empty array if the directory hasn't been created yet
        if (error.code === 'ENOENT') {
            return [];
        }
        throw error;
    }

    const sessionFileRegex = /^session-(.+)\.json$/;
    const ids = [];

    for (const entry of entries) {
        if (entry.isFile()) {
            const match = entry.name.match(sessionFileRegex);
            if (match) {
                ids.push(match[1]);
            }
        }
    }

    return ids;
}

/**
 * Validates that filePath is inside allowedDir, creates parent directories,
 * and writes string content to the file.
 * @param {string} filePath - The target file path
 * @param {string} content - The string content to write
 * @param {string} allowedDir - The root directory where writes are permitted
 */
export async function writeStringToFile(filePath, content, allowedDir) {
    if (!isFileInDirectory(filePath, allowedDir)) {
        throw new Error(`Security error: "${filePath}" is outside the allowed directory "${allowedDir}"`);
    }

    const dir = path.dirname(filePath);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(filePath, content, 'utf8');
}

/**
 * Validates and serializes an array, then writes it to a JSON file.
 * @param {string} filePath - The full path to the target .json file
 * @param {Array} dataArray - The array to serialize and save
 * @param {string} allowedDir - The root directory where writes are permitted
 */
export async function saveJsonArray(filePath, dataArray, allowedDir) {
    if (!Array.isArray(dataArray)) {
        throw new TypeError('Expected dataArray to be an Array');
    }

    const jsonString = JSON.stringify(dataArray, null, 2);
    await writeStringToFile(filePath, jsonString, allowedDir);
}

/**
 * Reads a text file from disk and returns its string contents.
 * @param {string} filePath - The full path to the target file
 * @param {string} allowedDir - The root directory where reads are permitted
 * @returns {Promise<string>} The raw UTF-8 file contents
 */
export async function readFile(filePath, allowedDir) {
    if (!isFileInDirectory(filePath, allowedDir)) {
        throw new Error(`Security error: "${filePath}" is outside the allowed directory "${allowedDir}"`);
    }

    return await fs.readFile(filePath, 'utf8');
}

/**
 * Reads a JSON file from disk and parses its contents into an object or array.
 * @param {string} filePath - The full path to the target .json file
 * @param {string} allowedDir - The root directory where reads are permitted
 * @returns {Promise<any>} The parsed JavaScript object or array
 */
export async function readJsonFile(filePath, allowedDir) {
    const fileContent = await readFile(filePath, allowedDir);

    try {
        return JSON.parse(fileContent);
    } catch (error) {
        // Provide clearer context if the JSON itself is malformed
        if (error instanceof SyntaxError) {
            throw new Error(`Invalid JSON syntax in file "${filePath}": ${error.message}`);
        }
        throw error;
    }
}

const htmlvalidate = new HtmlValidate({
    extends: [
        "html-validate:standard", // Core HTML5 syntax, nesting, and tag rules
        "html-validate:document", // Enforces <!DOCTYPE html>, <html>, <head>, <title>, and <body>
    ],
    rules: {
        "require-sri": "off",
    },
});

export async function validateFullHtml(htmlString) {
    const report = await htmlvalidate.validateString(htmlString);

    if (report.valid) {
        return { valid: true, errors: [] };
    }

    return {
        valid: false,
        errors: report.results[0].messages.map(
            (msg) => `Line ${msg.line}:${msg.column} - ${msg.message} (${msg.ruleId})`
        ),
    };
}

export function stripMarkdownCodeBackticks(raw) {
    return raw.trim()
        .replace(/^```(?:html)?\s*\n?/i, "")
        .replace(/\n?```\s*$/, "")
        .trim();
}
