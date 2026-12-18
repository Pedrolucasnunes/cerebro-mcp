/**
 * An in-memory stand-in for the Workers AI binding (`env.AI`), for the one thing the Worker asks of
 * it: the embeddings of a list of texts. Tests put it in the env they hand the Worker.
 *
 * It answers the way bge-m3 does for `{ text: string[] }`: `{ shape: [n, 1024], data, pooling }`,
 * one list of 1024 numbers per text, in the order of the texts. The numbers come from the text
 * itself, so the same text always gets the same ones and a test can tell which text a vector is for.
 * They don't follow meaning, so a search test chooses the vectors that matter with `embedAs`.
 */
export class FakeAi {
	/** Every call the Worker made, in order: the model, and the inputs it sent. */
	readonly calls: { model: string; inputs: EmbeddingInputs }[] = [];
	/** When set, a call fails with this error if any of its texts makes it return true. */
	failWhen: ((text: string) => boolean) | undefined;
	/** While set, every call waits for it before answering: `pause` sets it. */
	private paused: Promise<void> | undefined;
	/** The vectors chosen with `embedAs`, by the text a text has to contain to get one. */
	private readonly chosen: { marker: string; vector: number[] }[] = [];

	/**
	 * From now on, every text that contains `marker` embeds as `vector`, instead of the numbers from
	 * its hash. A test uses it to decide which texts are close: a query, and the passage it should
	 * find. When a text contains more than one marker, the first one chosen wins.
	 */
	embedAs(marker: string, vector: number[]): void {
		this.chosen.push({ marker, vector });
	}

	/**
	 * Makes every call wait until the function it returns is called. A test uses it to see what the
	 * Worker did before the embeddings came back.
	 */
	pause(): () => void {
		const { promise, resolve } = Promise.withResolvers<void>();
		this.paused = promise;
		return () => {
			this.paused = undefined;
			resolve();
		};
	}

	readonly run = async (model: string, inputs: EmbeddingInputs) => {
		this.calls.push({ model, inputs });
		await this.paused;
		const texts = typeof inputs.text === "string" ? [inputs.text] : inputs.text;
		if (this.failWhen !== undefined && texts.some(this.failWhen)) {
			throw new Error("Simulated Workers AI failure");
		}
		return { shape: [texts.length, DIMENSIONS], data: texts.map((text) => this.embeddingFor(text)), pooling: "cls" as const };
	};

	/** The vector chosen for `text` with `embedAs`, or else the one from its hash. */
	private embeddingFor(text: string): number[] {
		const chosen = this.chosen.find(({ marker }) => text.includes(marker));
		// A copy, so nothing the Worker does with it reaches the test's vector.
		return chosen ? [...chosen.vector] : embeddingOf(text);
	}
}

/** What the Worker sends to bge-m3: one text or a list, and whether to cut texts that are too long. */
interface EmbeddingInputs {
	text: string | string[];
	truncate_inputs?: boolean;
}

/** bge-m3 gives 1024 numbers per text, and the index `cerebro` holds vectors of that size. */
export const DIMENSIONS = 1024;

/** The fake embedding of `text`: 1024 numbers between 0 and 1, the same every time for the same text. */
export function embeddingOf(text: string): number[] {
	// A simple hash of the text (not a real embedding), so different texts get different numbers.
	let hash = 0;
	for (const char of text) {
		hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 1_000_003;
	}
	return Array.from({ length: DIMENSIONS }, (_, position) => ((hash + position) % 1000) / 1000);
}

/**
 * The vector a search test gives its query with `embedAs`: 1 in the first position, 0 in the rest.
 * Against it, a hash embedding scores under 0.06, since its first number is under 1 and its length
 * over 18.
 */
export const QUERY_VECTOR = vectorScoring(1);

/**
 * A vector whose cosine with QUERY_VECTOR is `score`, so a test decides how close each passage is.
 * It holds `score` in the first position and what's left of a length of 1 in the second, so its
 * cosine with QUERY_VECTOR is `score` divided by 1.
 */
export function vectorScoring(score: number): number[] {
	return Array.from({ length: DIMENSIONS }, (_, position) => (position === 0 ? score : position === 1 ? Math.sqrt(1 - score * score) : 0));
}
