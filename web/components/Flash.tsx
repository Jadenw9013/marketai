export function Flash({ ok, err }: { ok?: string | string[]; err?: string | string[] }) {
  const o = Array.isArray(ok) ? ok[0] : ok;
  const e = Array.isArray(err) ? err[0] : err;
  return (
    <>
      {e ? (
        <div className="notice err" role="alert">
          <p>{e}</p>
        </div>
      ) : null}
      {o ? (
        <div className="notice ok" role="status">
          <p>{o}</p>
        </div>
      ) : null}
    </>
  );
}
