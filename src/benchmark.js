import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { harnessMain } from './index.js';
import { setTraceFilename } from './telemetry-from-ai.js';

const BENCHES = {
    'basic-hello': [
        'Say hello',
        '/exit',
    ],
    'planner-chat-3turn': [
        [
            `I want to build a personal developer blog and portfolio site with a minimalist, retro-terminal aesthetic.`,
            `Let's brainstorm first, do not create, save, or write any files yet, just reply in chat.`,
            `What pages should I include, and what layout sections would you recommend for the homepage?`,
        ].join("\n"),
        [
            `That's a solid starting point. Let's keep it focused and drop the Contact page, we can just put email and`,
            `GitHub links in the footer and About page instead. For the aesthetic, let's go with an amber-on-charcoal`,
            `palette instead of green-on-black. Still don't create any files yet: how should we structure the About Me`,
            `page and the Featured Projects section so they fit that retro-terminal vibe?`,
        ].join("\n"),
        [
            `Love the whoami system info block and ls -la project listings, let's skip the progress bars in the skills`,
            `matrix though and keep it plain text tags so it stays clean. Don't create any files yet; can you summarize`,
            `our finalized 4-page site structure and style rules so we have a clear checklist before we start building?`,
        ].join("\n"),
        '/exit',
    ],
    'create-about-explicit': [
        [
            `I need you to create and style an about page for my blog. Style it with tailwind classes. Save it to './benchOut/createAbout.html'.`,
            `Here are the requirements:`,
            `- A site header that contains a title on the left and site navigation on the right.`,
            `- The site title should be "Faison's Blog" and have a font size of 3 rem.`,
            `- The site navigation must have two links: Home (href: '/'), About (href: '/about').`,
            `- The site header background color should be a medium-dark blue.`,
            `- The main content section is below the header and should have a white background color.`,
            `- The page title is "About the Blog" and is at the top of the main section, and font size should be 2 rem.`,
            `- Put three placeholder paragraphs under the page title in the main section. Put pleasant space between the paragraphs.`,
            `- The site footer is below the main content section, and its background color should be dark blue.`,
            `- The site footer should have the normal copyright statement you see on websites.`,
        ].join("\n"),
        '/exit',
    ],
    'create-update-explicit': [
        [
            `I need you to create and style an about page for my blog. Style it with tailwind classes. Save it to './benchOut/createAbout.html'.`,
            `Here are the requirements:`,
            `- A site header that contains a title on the left and site navigation on the right.`,
            `- The site title should be "Faison's Blog" and have a font size of 3 rem.`,
            `- The site navigation must have two links: Home (href: '/'), About (href: '/about').`,
            `- The site header background color should be a medium-dark blue.`,
            `- The main content section is below the header and should have a white background color.`,
            `- The page title is "About the Blog" and is at the top of the main section, and font size should be 2 rem.`,
            `- Put three placeholder paragraphs under the page title in the main section. Put pleasant space between the paragraphs.`,
            `- The site footer is below the main content section, and its background color should be dark blue.`,
            `- The site footer should have the normal copyright statement you see on websites.`,
        ].join("\n"),
        `Please wrap the site title in a link to the homepage (href: '/')`,
        '/exit',
    ],
    'create-about-vague': [
        [
            `I need you to create and style an about page for my blog using HTML and tailwind classes.`,
            `Please include the usual secitions (header, body, footer).`,
            `Call it "Faison's Blog" and put some placeholder text in the body.`,
            `And add something to surprise me. Save it to ./benchOut/about.html`,
        ].join("\n"),
        '/exit',
    ],
    'create-update-vague': [
        [
            `I need you to create and style an about page for my blog using HTML and tailwind classes.`,
            `Please include the usual secitions (header, body, footer).`,
            `Call it "Faison's Blog" and put some placeholder text in the body.`,
            `And add something to surprise me. Save it to ./benchOut/about.html`,
        ].join("\n"),
        [
            `Thank you, this is a good first pass! We have to make some updates though.`,
            `Let's change the header and footer colors to shades of green. Remove "All rights reserved." from the footer.`,
            `And remove the Contact link.`,
            `Also, I like the surprise text, but its width grows beyond the width of the page. Maybe if you use flex on the footer,`,
            `then you can make the width of the Surprise paragraph contain just the text and not be the whole width of the page.`,
        ].join("\n"),
        '/exit',
    ],
};

export function getBenchmarkInputFunc(benchTest) {
    if (!(benchTest in BENCHES)) {
        throw new Error('Invalid benchmark test');
    }

    let nextStep = 0;

    return async (promptStart) => {
        const prompt = BENCHES[benchTest][nextStep++];
        console.log(`${promptStart}${prompt}`);
        return prompt;
    }
}

async function benchMain(testName, testRuns = 5) {
    if (testName === 'ALL') {
        console.log('=== Running all tests! ===')
        for (const tName of Object.keys(BENCHES)) {
            await benchMain(tName, testRuns);
        }
        return;
    }

    if (!(testName in BENCHES)) {
        console.log('Invalid test name');
        return;
    }

    setTraceFilename(`traces-bench-${Date.now()}-${testName}.jsonl`);

    console.log({ testName, testRuns });

    for (let i = 0; i < testRuns; i++) {
        const id = `benchmark_${randomUUID().slice(0, 8)}`;
        await harnessMain(process.env.ENDPOINT, undefined, {
            getUserPrompt: getBenchmarkInputFunc(testName),
            modelOptions: {
                seed: 150,
                temperature: 0,
            },
            spanAttributes: {
                'zuharness.benchmark_name': testName,
                'zuharness.benchmark_id': id,
            }
        });
    }
}

console.log(process.argv);

const currentFile = import.meta.filename;
const entryFile = path.resolve(process.argv[1]);
const isMain = currentFile === entryFile;

if (isMain) {
    const [testName, testRuns] = process.argv.slice(2);
    await benchMain(testName, testRuns);
}
