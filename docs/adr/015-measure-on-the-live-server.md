# ADR 015: The eval and the latency measurements run on the live server, with marked ideas that the script deletes

| | |
|---|---|
| **Status** | Proposed |
| **Date** | 2026-12-22 |

## Context

Spec §11 needs numbers from the system I actually use:
- §11.1, how well search finds the notes: recall@5 and MRR over my golden set;
- §11.2, how long a write and a search take, and how long search takes to show a new note and to drop a deleted one.

The second part is mostly Vectorize applying changes, which took minutes in PR 3's manual test, not the seconds its docs mention (§3). It depends on the real index, the real webhook and the real notes repo.

Some golden questions have more than one right answer: a decision recorded in `decisoes/`, say, and the study note it came from. With one `expected` path, the other note would count as a miss.

The measurement has to write to the real notes. Those writes mustn't stay in the notes or reach the eval's numbers.

## Decision

**Both scripts** connect to the live Worker with the official MCP client and the token from `CEREBRO_MCP_TOKEN`, and they list the tools first (ADR 013).
- They're pinned to the 2026-07-28 protocol, so every request names its method and tool in the `Mcp-Method` and `Mcp-Name` headers, which the logs of PR 5b's measurement window can group by.
- They send their own `User-Agent`, `cerebro-eval` or `cerebro-measure`, so their requests can be told apart from the Claude app's.

**The golden set's `expected`** is a note's path, or a list of paths when more than one note answers the question.
- A case is a hit (recall@5) when any path in its list is among the first 5 results.
- Its reciprocal rank is 1 over the position of the first result, from the top, that's in its list: with `expected` [a, b] and results [b, x, a], b sets it at 1. A miss gives 0. MRR is the mean.

**Each measurement run:**
1. times a search for the run's text;
2. times `save_idea` writing an idea with that text;
3. searches for the text right after the answer, and then again 3 s after each answer, for up to 10 notes, until the idea comes back. Write to searchable is the time from `save_idea`'s answer to that search's answer;
4. deletes the idea with `delete_note`, and searches the same way until it's gone.

Each wait gives the run up after 15 minutes. The runs go one at a time, so the notes hold one idea at a time, unless a delete fails. p50, p90 and the maximum are by nearest rank: of n times in order, the one at position ⌈p/100 × n⌉. Search and Write are shown in whole milliseconds, and the two waits in seconds with one decimal.

**Every idea it writes is marked twice:**
- its title is `Medição automática do cerebro-mcp <id> rodada <n>`, with 6 random hex digits as the measurement's id, so its path is `ideias/<date>-medicao-automatica-do-cerebro-mcp-<id>-rodada-<n>.md`;
- its text is "Ideia criada por scripts/measure.ts para medir a busca; ele a apaga no fim. Rodada <n> da medição <id>."

The script deletes each idea at the end of its run, and right away when the run fails or Ctrl+C stops it. Before the first run and after the last, it reads every note in `ideias/` with such a path, and deletes those whose whole text is still exactly what `save_idea` wrote for that id and run. That also catches an idea it never learned the path of, after a crash.

**The eval stays clear of them:** it refuses to start while an idea named as a measurement's is in the notes, and it stops when one comes back in a search, since a deleted note stays in search for minutes (§3).

## Alternatives considered

- **A Worker, an index and a notes repo only for measuring:** nothing would touch my notes, but it would measure another system, with a nearly empty index, its own webhook and its own setup.
- **The reciprocal rank by the list's order** (the first path listed must come first): it rewards the order I wrote the list in, not search.
- **Interpolated percentiles:** with 10 times, p90 would fall between the 9th and the 10th, a time that never happened.
- **Deleting by the name alone, or by the sentence anywhere in the text:** one of my own ideas could have a title that starts the same, and quote the sentence. Only the exact note the script wrote goes, so an idea I changed stays too. Reading costs a `read_note` per idea, and there's normally none.
- **Searching more often than every 3 s:** a little more precision, for more searches against the month's allowance.

## Consequences

- A run of 10 makes 20 commits in `cerebro-notas` (`save_idea: …` and `delete_note: …`) and 20 webhook deliveries, and takes 40 minutes to about 1h40: 4 to 10 minutes a run. On 2026-12-23 a run took about 4 minutes at the median and about 6 at most (§11.2); in PR 3's test it would have taken about 10, with up to 4 minutes until the idea showed and about 6 until it was gone (§3). The warning before the runs gives the whole range, since it says how long to keep the computer awake.
- That's about 500 to 1,300 searches, with a search every 3 s plus its own 1.7 s, as on 2026-12-23. Each is 1,024 queried dimensions, so they're under 5% of the Free plan's 30 million a month (§10). If every wait ran to its 15-minute limit, it would be under 6,000 searches, about 20%.
- While it runs, nothing else may write to the notes: two writes at the same moment get `409`, and a run fails (§10).
- The times include my network and my computer: they're what I see from here, on that day, not the platform's alone.
- Polling every 3 s puts each wait up to about 3 s, plus one search's time, over the moment the change landed.
- An idea deleted seconds after its save, when a run fails or Ctrl+C stops it right then, can stay in search for good: the save's push can write its vectors after the delete's push removed them (spec §10). The eval stops while it comes back, and redelivering the delete's push removes it.

## Revisit when

The index grows to thousands of vectors, v2 changes how search works, or the measurement has to run without me, in CI.
