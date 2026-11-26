import { useEffect } from 'react';
import { forgetNotices, useNotices } from './slice-shown';

/**
 * What answers have said beside themselves since the page was opened: an act that was recorded
 * while its line in the gate log could not be written. Shown on every page that writes; gone
 * when the page is left.
 */
export function Notices() {
  const notices = useNotices();
  useEffect(() => forgetNotices, []);
  return (
    <>
      {notices.map((notice) => (
        <p className="notice notice-warning" role="status" key={notice}>
          {notice}
        </p>
      ))}
    </>
  );
}
