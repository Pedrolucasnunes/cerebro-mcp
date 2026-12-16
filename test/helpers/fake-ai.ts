/**
 * An in-memory stand-in for the Workers AI binding (`env.AI`), for the one thing the Worker asks of
 * it: the embeddings of a list of texts. Tests put it in the env they hand the Worker.
 *
 * It answers the way bge-m3 does for `{ text: string[] }`: `{ shape: [n, 1024], data, pooling }`,
 * one list of 1024 numbers per text, in the order of the texts. The numbers come from the text
 * itself, so the same text always gets the same ones and a test can tell which text a vector is for.
 */
export class FakeAi {
	/** Every call the Worker made, in order: the model, and the inputs it sent. */
	readonly calls: { model: string; inputs: EmbeddingInputs }[] = [];
	/** When set, a call fails with this error if any of its texts makes it return true. */
	failWhen: ((text: string) => boolean) | undefined;
	/** While set, every call waits for it before answering: `pause` sets it. */
	private paused: Promise<void> | undefined;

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
		return { shape: [texts.length, DIMENSIONS], data: texts.map(embeddingOf), pooling: "cls" as const };
	};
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
