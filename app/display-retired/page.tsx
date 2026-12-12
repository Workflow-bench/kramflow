// Shown on a screen that was retired from the Displays page. It carries no event data and no link back into one: previous private content is gone from this tab.
export default function DisplayRetired() {
  return (
    <main className="grid min-h-screen place-items-center bg-black p-8 text-center text-neutral-200">
      <div><h1 className="text-2xl font-semibold">This screen has been retired</h1><p className="mt-3 max-w-md text-neutral-400">It no longer shows any event. To use it again, open a new link or enter a new code from the Displays page.</p></div>
    </main>
  );
}
