# Harness

This harness is my exploration into how LLMs are used in agentic systems.

It started with me installing Ollama with gemma4:e2b on my laptop, learning (from the LLM)
how LLMs actually work, and then playing with Ollama's REST API.

Also, the base Ollama chat didn't have a `/rewind` feature, which is another reason
why I decided to try making it myself.

## Goals

### V3 Goals

This stage began because I wanted to have llama3:8b create a basic blog post page
(html and tailwind classes). When I swapped to that model and gave a short promnpt,
I got an error saying the model doesn't support tools.

So now my goal is to make a setup where I prompt gemma4:e2b (which supports tools),
gemma4 would then prompt llama3, llama3 would generate the html, and then gemma4
would save it to a file (I refined this idea better later). So this is a multi-agent workflow.


- [ ] Refactor my prompt sending code to work more like a loop.
  - I'm calling this a **prompt loop** for now, meaning a user prompt triggers a loop which doesn't end until the prompt is answered.
  - Here's an example. For this example, a loop can occur when the harness validates the html returned by llama3:
    - Prompt loop starts when I say "Create a basic home page with x details".
    - Gemma4 takes the details and calls the tool to generate and save the html
    - harness handles the tool call by first prompting llama3 with the homepage details
    - llama3 returns the html
    - The harness validates the html (and reprompts llama3 if it's invalid)
    - When valid, the harness saves to the filepath provided by gemma4 earlier
    - When saved, the harness sends a tool message to gemma4 saying that it's generated and saved
    - Then gemma4 sends a message to the user, which ends the loop
- [ ] Make a way for gemma4 to get llama3 to make html
  - [x] Determine how to do this
    - Going to make a tool that the harness understands means "have llama3 make the file, and then save to file at path
  - [ ] Create the tool
  - [ ] Add harness code to handle the tool call and respond to gemma4
    - Must have html validation and reprompt llama3 to fix it if not valid
- [ ] Finish some session context stuff
  - [ ] Allow removing most recent prompt loop from session history

### V2 Goals

This stage was mostly switching to the /chat endpoint. Turns out the /generate
endpoint is an older one, and the /chat endpoint was designed to be in line with
modern agentic chat use. So the messages param is a built in way of managing
chat history context (and it works great!)

- [x] Refactor to use the /chat endpoint
- [x] Rework the session context history
  - [x] Hold in memory
  - [x] Save to a file
  - [x] Load from file
  - [ ] Remove prompt loops from context
- [x] Make some basic tools for the LLM
  - [x] `pwd` to get the current working directory
  - [x] `ls` which isn't really ls, it just returns all things in the current working directory
- [x] Get the LLM to use the tools

### V1 Goals

These goals were mostly completed when I was using the /generate endpoint.
When I decided to start implementing tools for the LLM to use, I learned about
the /chat endpoint, so had to rewrite the "memory" code to use the new endpoint's
messages array.

- [x] Basic TUI that allows user input and gives some canned response
- [x] Build out session history
  - [x] Hold in memory
  - [ ] Save to a file
- [x] Allow to remove items from context
- [ ] Allow items to be pulled back into context
- [x] Send requests to the LLM

