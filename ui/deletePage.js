/**
 * Take a page's public link down before deleting it. Deleting never takes a
 * link down by itself, so the service refuses (409 `shared`) while the
 * platform's publish-token hint exists or the share record says `published`.
 *
 * Both signals are cleared unconditionally, whatever the screen believes about
 * the share: the record can say stopped while the link is live (a re-share
 * whose record was never saved). `unpublish` succeeds when nothing is public,
 * and it is what removes the platform's hint. The share record is then
 * removed rather than rewritten as stopped: a removal is never refused by the
 * storage cap, and the service treats a missing record as not shared. A
 * queued removal has not happened yet, so it stops the deletion.
 *
 * Only the installation owner may stop sharing, so a shared-browser guest gets
 * 403 even when nothing is public. Then nothing is taken down, the record is
 * left as it is (removing a `published` record while the link is live would
 * defeat the service's check), and the service decides: it deletes a page
 * that is not public and refuses one that still looks public. Every other
 * failure stops the deletion.
 */
export async function takeDownPublicLink(storage, artifactId) {
  try {
    try {
      await storage.unpublish(artifactId)
    } catch (error) {
      if (error?.status === 403) return
      throw error
    }
    const removed = await storage.remove(`shares/${artifactId}.json`)
    if (removed?.queued) throw new Error('The share record removal is still pending.')
  } catch {
    throw new Error('Couldn\u2019t take the public link down. Nothing was deleted; try again.')
  }
}

/**
 * Delete a page through the Pages service, the single owner of publishing and
 * deleting. The service removes the record before any content and records a
 * permanent tombstone, all serialized with agent publishes, so a publish can
 * never land between the steps or bring a deleted page back.
 *
 * Anything other than a confirmed "deleted" answer keeps the page: the screen
 * never removes page files itself, because that would be a second writer the
 * service cannot serialize.
 */
export async function removePageStorage(storage, artifactId) {
  let result
  try {
    result = await storage.deletePage(artifactId)
  } catch (error) {
    const detail = error?.message ? ` (${error.message})` : ''
    throw new Error(`Page deletion could not be confirmed${detail}. Try again.`)
  }
  if (result?.status !== 'deleted' || result?.id !== artifactId) {
    throw new Error('Page deletion could not be confirmed. Try again.')
  }
  return result
}
