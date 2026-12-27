import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  defaultChannels,
  groups,
  categories,
  studyReminder,
  describe,
  validEndpoint
} from '../../src/services/client/notificationRules.js'
import { NOTIFICATION_TYPE } from '../../src/constants/index.js'

test('every event has one of six independently configurable channels', () => {
  assert.deepEqual(Object.keys(categories).sort(), Object.values(NOTIFICATION_TYPE).sort())
  assert.equal(groups.length, 6)
  const channels = defaultChannels()
  channels.messages.push = true
  assert.equal(channels.messages.inbox, true)
  assert.equal(channels.friends.push, false)
  assert.equal(defaultChannels().messages.push, false)
})
test('due cards take priority over a generic reminder', () => {
  assert.equal(studyReminder(5, false).due, 5)
  assert.equal(studyReminder(5, true).due, 5)
  assert.equal(studyReminder(0, true), null)
  assert.ok(studyReminder(0, false).title)
})
test('open the intended destination without accepting arbitrary links', () => {
  const path = (type, data = {}) => describe({ _id: 'n', type, data, actorId: { _id: 'sender' } }).path
  assert.equal(path('direct_message'), '/friends?chat=sender')
  assert.equal(path('review', { due: 4 }), '/reviews/due')
  assert.equal(path('announcement', { path: 'https://example.org' }), '/notifications/n')
  assert.equal(path('invite'), '/notifications/n')
  assert.equal(path('premium'), '/plan-settings')
})
test('only support HTTPS subscriptions from push providers', () => {
  for (const host of ['fcm.googleapis.com', 'web.push.apple.com', 'updates.push.services.mozilla.com'])
    assert.ok(validEndpoint('https://' + host + '/x'))
  for (const endpoint of [
    'http://fcm.googleapis.com/x',
    'https://push.apple.com.example.org/',
    'https://localhost/x',
    'file:///tmp/file'
  ])
    assert.ok(!validEndpoint(endpoint))
})
