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
