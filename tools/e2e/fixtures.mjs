// Recorded-shape provider streams for the browser verification. Each builder returns
// the raw SSE body the extension's parser must consume, in the shape the live
// provider (and the Android app's fixture server) sends.

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function sse(payload) {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function namedSse(type, payload) {
  return `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
}

/** One Exa-shaped SSE event carrying a piece of answer text, for scripted answers. */
export function exaDelta(content) {
  return sse({ choices: [{ index: 0, delta: { content } }] });
}

/** One Exa-shaped SSE event carrying the answer's sources, for scripted answers. */
export function exaCitations(citations) {
  return sse({ citations });
}

/** Exa: `choices[].delta.content` deltas, then a citations chunk, then a cost chunk. */
export async function writeExaStream(stream) {
  const encoder = new TextEncoder();
  const deltas = [
    "# Grid-scale batteries are the default answer\n\n",
    "Utilities now order four-hour lithium systems first [1], and the economics flipped [2].\n\n",
    "## Why it changed\n\n- Cells got cheaper [1].\n- Queues got shorter [2].\n",
  ];
  for (let index = 0; index < deltas.length; index += 1) {
    stream.enqueue(encoder.encode(sse({ choices: [{ index: 0, delta: { content: deltas[index] } }] })));
    await sleep(40);
  }
  stream.enqueue(
    encoder.encode(
      sse({
        citations: [
          {
            url: "https://www.eia.gov/todayinenergy/detail.php?id=1",
            title: "EIA: battery storage buildout",
            publishedDate: "2026-11-18T08:00:00.000Z",
            author: "EIA",
            favicon: "https://www.eia.gov/favicon.ico",
            text: "Storage additions doubled year over year.",
          },
          {
            url: "https://www.reuters.com/business/energy/storage-2026/",
            title: "Storage becomes the default peaker",
            author: "Reuters",
            text: "Costs fell below $180/kWh.",
          },
        ],
      }),
    ),
  );
  await sleep(40);
  stream.enqueue(encoder.encode(sse({ costDollars: { total: 0.0123 } })));
  stream.close();
}

/** Parallel: Responses-style SSE whose annotations become `[n]` markers. */
export async function writeParallelStream(stream) {
  const encoder = new TextEncoder();
  const annotation = {
    type: "url_citation",
    url: "https://docs.parallel.ai/grid-storage",
    title: "Parallel on grid storage",
    start_index: 0,
    end_index: 12,
  };
  const events = [
    namedSse("response.created", { type: "response.created", sequence_number: 0 }),
    namedSse("response.output_item.added", {
      type: "response.output_item.added",
      sequence_number: 1,
      item: {
        id: "ws_1",
        type: "web_search_call",
        status: "in_progress",
        action: { type: "search", query: "grid storage default peaker", queries: ["grid storage default peaker"] },
      },
    }),
    namedSse("response.output_item.added", {
      type: "response.output_item.added",
      sequence_number: 2,
      item: { id: "msg_1", type: "message", status: "in_progress", role: "assistant", content: [] },
    }),
    namedSse("response.output_text.delta", { type: "response.output_text.delta", sequence_number: 3, delta: "Grid storage " }),
    namedSse("response.output_text.delta", {
      type: "response.output_text.delta",
      sequence_number: 4,
      delta: "is now the default peaker.",
    }),
    namedSse("response.output_item.done", {
      type: "response.output_item.done",
      sequence_number: 5,
      item: { id: "ws_2", type: "web_search_call", status: "completed", action: { type: "open_page", url: "https://example.com/grid-report" } },
    }),
    namedSse("response.output_text.annotation.added", {
      type: "response.output_text.annotation.added",
      sequence_number: 6,
      annotation,
    }),
    namedSse("response.output_text.done", {
      type: "response.output_text.done",
      sequence_number: 7,
      text: "Grid storage is now the default peaker.",
    }),
    namedSse("response.completed", {
      type: "response.completed",
      sequence_number: 8,
      response: {
        output: [
          {
            id: "msg_1",
            type: "message",
            status: "completed",
            role: "assistant",
            content: [
              {
                type: "output_text",
                text: "Grid storage is now the default peaker.",
                annotations: [annotation],
              },
            ],
          },
        ],
      },
    }),
  ];
  for (const event of events) {
    stream.enqueue(encoder.encode(event));
    await sleep(35);
  }
  stream.close();
}

/** Brave: `<answer>` with an inline `<citation>` tag and a `<usage>` tag. */
export async function writeBraveStream(stream) {
  const encoder = new TextEncoder();
  const chunks = [
    "<answer>Paris is the capital",
    `.<citation>${JSON.stringify({
      url: "https://en.wikipedia.org/wiki/Paris",
      favicon: "https://en.wikipedia.org/favicon.ico",
      snippet: "<b>Paris</b>  is the capital of France",
    })}</citation> It has`,
    " 2.1 million residents.</answer>",
    '<usage>{"X-Request-Requests":1}</usage>',
  ];
  for (const content of chunks) {
    stream.enqueue(encoder.encode(sse({ choices: [{ index: 0, delta: { content } }] })));
    await sleep(40);
  }
  stream.enqueue(encoder.encode("data: [DONE]\n\n"));
  stream.close();
}

/** A stream that writes one delta and then holds the connection, for the Stop button. */
export async function writeSlowStream(stream) {
  const encoder = new TextEncoder();
  stream.enqueue(encoder.encode(sse({ choices: [{ index: 0, delta: { content: "Working on it" } }] })));
  await sleep(8000);
  try {
    stream.enqueue(encoder.encode(sse({ choices: [{ index: 0, delta: { content: " too long" } }] })));
    stream.close();
  } catch {
    // the extension aborted the request
  }
}

/** What each provider's request must look like when the panel asks. */
export const EXPECTED_ANSWER_REQUEST = {
  exa: {
    url: "https://api.exa.ai/answer",
    header: "x-api-key",
    bodyKeys: ["query", "stream", "model", "systemPrompt"],
  },
  parallel: {
    url: "https://api.parallel.ai/v1/responses",
    header: "x-api-key",
    bodyKeys: ["model", "input", "instructions", "reasoning", "stream"],
  },
  brave: {
    url: "https://api.search.brave.com/res/v1/chat/completions",
    header: "x-subscription-token",
    bodyKeys: ["model", "stream", "messages", "enable_citations", "web_search_options"],
  },
};

export const STREAM_WRITERS = {
  exa: writeExaStream,
  parallel: writeParallelStream,
  brave: writeBraveStream,
};

/** Text the panel must render for each fixture, and the sources it must list. */
export const EXPECTED_RENDER = {
  exa: {
    contains: ["Grid-scale batteries", "Cells got cheaper"],
    markers: ["[1]", "[2]"],
    sources: ["eia.gov", "reuters.com"],
    count: 2,
  },
  parallel: {
    contains: ["Grid storage", "is now the default peaker"],
    markers: ["[1]"],
    sources: ["docs.parallel.ai", "example.com"],
    count: 2,
  },
  brave: {
    contains: ["Paris is the capital", "2.1 million residents"],
    markers: ["[1]"],
    sources: ["en.wikipedia.org"],
    count: 1,
  },
};
