/** EarSync logo mark + wordmark for page headers. */
export function Brand() {
  return (
    <span className="brand">
      {/* eslint-disable-next-line @next/next/no-img-element -- static export, tiny local asset */}
      <img src="/brand/mark.png" alt="" width={26} height={32} />
      <span className="brand-name">
        Ear<span className="brand-sync">Sync</span>
      </span>
    </span>
  );
}
