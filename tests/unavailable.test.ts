import { describe, expect, test } from 'bun:test'
import { isGeoBlocked, isUnavailableEntry, isUnavailableError, isUnexplainedRefusal } from '../shared/unavailable'
import { normalizeMedia } from '../shared/normalize'

describe('videos that are gone for good (#17)', () => {
  test.each([
    'Video unavailable. This video is private',
    "Private video. Sign in if you've been granted access to this video. This video needs a login: Settings › Network › Cookies from browser",
    'Video unavailable. This video has been removed by the uploader',
    'Video unavailable. This video is no longer available because the YouTube account associated with this video has been terminated.',
    'Video unavailable. This video is no longer available due to a copyright claim by Some Label',
    "This video has been removed for violating YouTube's Terms of Service",
    'This video is unavailable',
    'Video unavailable. It was blocked due to the claimed content by Some Label.',
    "This video has been removed for violating YouTube's policy on hate speech. Learn more about combating hate speech in your country.",
    'Unable to download webpage: HTTP Error 404: Not Found',
    'HTTP Error 410: Gone',
  ])('gone: %s', (msg) => expect(isUnavailableError(msg)).toBe(true))

  test.each([
    'Video unavailable',
    'This video is not available',
    'The uploader has not made this video available in your country',
    'Video unavailable. This video contains content from Some Label, who has blocked it in your country on copyright grounds',
    'Video unavailable. The uploader has not made this video available in your country',
    'Video unavailable. This content isn’t available, try again later.',
    "Sign in to confirm you're not a bot",
    'Join this channel to get access to members-only content like this video',
    'Sign in to confirm your age. This video may be inappropriate for some users.',
    'Unable to extract uploader id; please report this issue',
    'Requested format is not available',
    'Unable to download webpage: <urlopen error timed out>',
    'Download stalled: no progress for 2 minutes',
  ])('fixable, kept: %s', (msg) => expect(isUnavailableError(msg)).toBe(false))

  test('country blocks get the proxy hint, other mentions of a country do not (#22)', () => {
    expect(isGeoBlocked('The uploader has not made this video available in your country')).toBe(true)
    expect(isGeoBlocked('This video is not available from your location due to geo restriction')).toBe(true)
    expect(isGeoBlocked('Learn more about combating hate speech in your country.')).toBe(false)
    expect(isGeoBlocked('Unable to extract geometry data')).toBe(false)
  })

  test('the cookie hint is only for a refusal without a reason (#22)', () => {
    expect(isUnexplainedRefusal('This video is not available')).toBe(true)
    expect(isUnexplainedRefusal('Video unavailable')).toBe(true)
    expect(isUnexplainedRefusal('This video is unavailable')).toBe(false) // deleted
    expect(isUnexplainedRefusal('Video unavailable. This video is private')).toBe(false)
  })

  test('playlist placeholders', () => {
    expect(isUnavailableEntry('[Private video]')).toBe(true)
    expect(isUnavailableEntry('[Deleted video]')).toBe(true)
    expect(isUnavailableEntry('Anything', 'private')).toBe(true)
    expect(isUnavailableEntry('My [Private video] reaction')).toBe(false)
    expect(isUnavailableEntry(undefined)).toBe(false)
  })

  test('normalizeMedia flags placeholder entries and leaves the rest alone', () => {
    const m = normalizeMedia(
      {
        _type: 'playlist',
        title: 'Mix',
        entries: [
          { id: 'a', url: 'https://www.youtube.com/watch?v=a', title: 'Real one', duration: 60 },
          { id: 'b', url: 'https://www.youtube.com/watch?v=b', title: '[Private video]' },
          { id: 'c', url: 'https://www.youtube.com/watch?v=c', title: '[Deleted video]' },
        ],
      },
      'https://www.youtube.com/playlist?list=x',
    )
    expect(m.entries?.map((e) => e.unavailable ?? false)).toEqual([false, true, true])
  })
})
