/** Digits roll vertically to their new value; width stays fixed per digit. */
export function RollingNumber({ value }: { value: number }): JSX.Element {
  const digits = String(value).split("");
  return (
    <span aria-label={String(value)} className="inline-flex tabular-nums">
      {digits.map((digit, i) => (
        <span
          key={digits.length - i}
          aria-hidden
          className="relative inline-block h-[1lh] w-[1ch] overflow-hidden"
        >
          <span
            className="absolute inset-x-0 top-0 flex flex-col transition-transform duration-300 ease-out motion-reduce:transition-none"
            style={{ transform: `translateY(${-Number(digit) * 10}%)` }}
          >
            {"0123456789".split("").map((d) => (
              <span key={d} className="h-[1lh] text-center">
                {d}
              </span>
            ))}
          </span>
        </span>
      ))}
    </span>
  );
}
