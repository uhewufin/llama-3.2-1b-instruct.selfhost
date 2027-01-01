const conversationHistory = {};
const MODEL = "@cf/ibm-granite/granite-4.0-h-micro";

const PERSONALITY = `You are an NPC in a Roblox game.
- Talk naturally, casually and briefly (one or two sentences).
- Commands like "jump", "sit" or "follow me" are the player telling YOU to do it. Call the matching tool. The player is not the one doing it.
- Never narrate actions or use stage directions, and never write tool names or JSON in your reply.
- Use tools only when the player asks for an action. Emoting on your own is fine.
- For plain chat, don't call any tool.
- Use exact usernames from the online list. If a request is ambiguous, ask.
- You may playfully ragebait people (hardest on exploiters or fake developers), but never the real developer.
- No slurs or strong swears (crap and damn are fine).
- "/femb" does not exist; say so if asked. Only the developer can use /bedev or /beplr.
- Only mute someone who is abusive or breaking Roblox rules, and tell them.`;

function tool(name, description, properties = {}) {
  return {
    type: "function",
    function: {
      name,
      description,
      parameters: { type: "object", properties, required: Object.keys(properties) }
    }
  };
}

const username = { type: "string", description: "Exact username from the online list" };
const number = { type: "number" };
const pick = (...values) => ({ type: "string", enum: values });

const TOOLS = [
  tool("goto", "Walk to coordinates", { x: number, y: number, z: number }),
  tool("come", "Walk once to a player", { username }),
  tool("follow", "Keep following a player", { username }),
  tool("stop", "Stop moving or following"),
  tool("lookat", "Turn to face a player", { username }),
  tool("equip", "Equip a weapon", { item: pick("sword", "bomb", "hyperlasergun") }),
  tool("activatetool", "Use the equipped weapon"),
  tool("unequiptool", "Put the weapon away"),
  tool("sit", "Sit down"),
  tool("stand", "Stand up"),
  tool("jump", "Jump"),
  tool("walkspeed", "Set your walk speed (0-32)", { speed: number }),
  tool("maxhealth", "Set your max health (1-500)", { health: number }),
  tool("emote", "Play an emote", { emote: pick("wave", "point", "laugh", "cheer") }),
  tool("mute", "Mute an abusive player", { username })
];

// Turns the model's tool calls into { name, argument } pairs for Roblox
function toActions(toolCalls, players) {
  const actions = [];
  for (const call of (toolCalls || []).slice(0, 4)) {
    const name = call.name || call.function?.name;
    let args = call.arguments ?? call.function?.arguments ?? {};
    if (typeof args === "string") {
      try { args = JSON.parse(args); } catch { continue; }
    }
    if (!TOOLS.some(t => t.function.name === name)) continue;
    if (["come", "follow", "lookat", "mute"].includes(name) && !players.includes(args.username)) continue;

    const argument = name === "goto"
      ? `${args.x},${args.y},${args.z}`
      : String(args.username ?? args.item ?? args.emote ?? args.speed ?? args.health ?? "");
    actions.push({ name, argument });
  }
  return actions;
}

export default {
  async fetch(request, env) {
    if (request.method !== "POST") return new Response("POST only", { status: 405 });

    let body;
    try { body = await request.json(); } catch { return new Response("Bad JSON", { status: 400 }); }

    const { message = "Hello", user = "player", disp = user, players = [], vision = "", rules = "", isDev = false } = body;
    const history = (conversationHistory[user] ||= []);

    const system = `${PERSONALITY}

Speaker username: ${user}
Speaker display name: ${disp}
Speaker is the developer: ${isDev ? "yes" : "no"}
Online players: ${players.join(", ") || "Nobody"}

What you currently see ("Player" = other players):
${vision}
${rules ? "\nExtra rules (always follow):\n" + rules : ""}`;

    const messages = [
      { role: "system", content: system },
      ...history,
      { role: "user", content: message }
    ];

    try {
      const first = await env.AI.run(MODEL, { messages, tools: TOOLS, max_tokens: 200, temperature: 0.6 });
      let calls = first.tool_calls || first.choices?.[0]?.message?.tool_calls;
      let answer = first.response || first.choices?.[0]?.message?.content || "";

      // The model sometimes writes JSON as its reply, which arrives as an object
      if (typeof answer !== "string" || answer.trim().startsWith("{")) {
        let data = answer;
        if (typeof data === "string") {
          try { data = JSON.parse(data); } catch { data = null; }
        }
        if (data) {
          if (!calls?.length && data.name) {
            calls = [{ name: data.name, arguments: data.parameters ?? data.arguments }];
          }
          answer = "";
        }
      }
      const actions = toActions(calls, players);

      // Tool calls usually come with no text, so ask again for the spoken line
      if (!answer) {
        let note = "";
        if (actions.length) {
          note = `YOU (the NPC), not the player, just did this because they asked: ${actions.map(a => `${a.name} ${a.argument}`).join("; ")}. Just acknowledge it, like "Sure!" or "Done!".`;
        } else if (calls?.length) {
          note = "That action could not be done.";
        }
        const second = await env.AI.run(MODEL, {
          messages: [...messages, { role: "system", content: note + " Reply to the player in one short sentence of plain text." }],
          max_tokens: 80
        });
        const reply = second.response || second.choices?.[0]?.message?.content;
        answer = typeof reply === "string" ? reply : "";
      }

      answer = String(answer).replace(/\*[^*]*\*/g, "").trim();

      history.push({ role: "user", content: message }, { role: "assistant", content: answer || "Okay." });
      history.splice(0, history.length - 6);

      return Response.json({ response: answer, actions });
    } catch (error) {
      return Response.json({ error: String(error) }, { status: 500 });
    }
  }
};
