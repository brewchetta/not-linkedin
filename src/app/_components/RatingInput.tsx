// One 1-5 rating question on the review form: a heading, an explanation of what the
// category covers, five clickable number "pills", and (for most categories) an
// optional comment box.
//
// It is a plain Server Component with NO JavaScript on the page: the pills are real
// radio buttons, which the browser already knows how to group, tick and submit. The
// radio itself is visually hidden (`sr-only` keeps it available to keyboards and
// screen readers) and the label beside it is styled as the pill. Tailwind's `peer`
// lets the pill react to its sibling radio being checked or focused.
import { RATING_WORDS, MAX_COMMENT, commentField, ratingField, type RatingKey } from "@/lib/reviews";

type Props = {
  category: { key: RatingKey; label: string; description: string; hasComment: boolean };
  // Pre-filled values when editing an existing review.
  rating?: number | null;
  comment?: string | null;
};

export default function RatingInput({ category, rating, comment }: Props) {
  const name = ratingField(category.key);
  const descId = `${name}-desc`;
  return (
    // <fieldset> + <legend> group the five radios under one question for screen readers.
    <fieldset className="panel p-5">
      <legend className="px-2 text-lg font-bold">{category.label}</legend>
      {/* The definition sits right next to the input, so everyone rates the same thing. */}
      <p id={descId} className="mb-3 text-sm text-muted">
        {category.description}
      </p>
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-describedby={descId}>
        {[1, 2, 3, 4, 5].map((n) => (
          <label key={n} className="cursor-pointer">
            {/* `required` on a radio group means "one of these must be picked". */}
            <input
              type="radio"
              name={name}
              value={n}
              defaultChecked={rating === n}
              required
              className="peer sr-only"
            />
            <span className="block min-w-20 border-[3px] border-bone px-4 py-2 text-center font-mono text-sm font-bold uppercase tracking-wide transition hover:bg-bone/15 peer-checked:border-acid peer-checked:bg-acid peer-checked:text-ink peer-focus-visible:outline-4 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus">
              {n} · {RATING_WORDS[n - 1]}
            </span>
          </label>
        ))}
      </div>
      {category.hasComment && (
        <label className="mt-4 block text-sm text-muted">
          Explain your {category.label.toLowerCase()} rating (optional)
          <textarea
            name={commentField(category.key)}
            defaultValue={comment ?? ""}
            rows={2}
            maxLength={MAX_COMMENT}
            className="mt-1 block w-full"
          />
        </label>
      )}
    </fieldset>
  );
}
