
import readline from "node:readline/promises";

async function start(input, output) {
    const rl = readline.createInterface({
        input,
        output,
    });

    let looping = true;

    while (looping) {
        const answer = await rl.question(">>> ");

        console.log(`The answer: ${answer}`);

        if (answer.charAt(0) === '/') {
            const command = answer.split('/')[1];
            switch (command) {
                case 'quit':
                case 'exit':
                    looping = false;
                    break;
            }
        }

        if (looping) {
            console.log('');
        }
    }


    rl.close();
}

await start(process.stdin, process.stdout);
