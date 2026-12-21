"""Exercise feed identity, public data boundaries and podcast delivery metadata."""

import copy
import hashlib
import json
import unittest
import xml.etree.ElementTree as ET
from datetime import datetime
from email.utils import parsedate_to_datetime

from build import ROOT, OUT
from podcast import ATOM, CONTENT, ITUNES, PODCAST, build_feed, validate_chapters, validate_cover


class Podcast(unittest.TestCase):
    def setUp(self):
        self.site = json.loads((ROOT / 'site.json').read_text())
        self.podcast = json.loads((ROOT / 'podcast.json').read_text())
        self.episode = json.loads((ROOT / 'episodes/2026-10-29.json').read_text())

    def feed(self, episodes=None, site=None, podcast=None):
        return ET.fromstring(build_feed(site or self.site, podcast or self.podcast,
                                       episodes or [self.episode], {'2026-10-29'}))

    def test_video_is_an_alternative_on_the_existing_item(self):
        day = self.episode['date']
        previous = self.feed().find('channel/item')
        root = ET.fromstring(build_feed(self.site, self.podcast, [self.episode], {day},
                                        video_lengths={day: 12345}))
        item, = root.findall('channel/item')
        for name in ('guid', 'pubDate'):
            self.assertEqual(previous.findtext(name), item.findtext(name))
        self.assertEqual(previous.find('enclosure').attrib, item.find('enclosure').attrib)
        alternate = item.find(f'{{{PODCAST}}}alternateEnclosure')
        self.assertEqual('video/mp4', alternate.get('type'))
        self.assertEqual('12345', alternate.get('length'))
        url = alternate.find(f'{{{PODCAST}}}source').get('uri')
        self.assertEqual(f'https://trendingnotpeak.com/video/{day}.mp4', url)
        self.assertIn(url, item.findtext('description'))
        self.assertIsNone(previous.find(f'{{{PODCAST}}}alternateEnclosure'))
        with self.assertRaisesRegex(ValueError, 'positive byte count'):
            build_feed(self.site, self.podcast, [self.episode], {day}, video_lengths={day: 0})

    def test_published_feed_has_real_resources_and_contact(self):
        root = ET.parse(OUT / 'feed.xml').getroot()
        channel = root.find('channel')
        items = channel.findall('item')
        episodes = {p.stem: json.loads(p.read_text()) for p in (ROOT / 'episodes').glob('*.json')}
        playable = {day: episode for day, episode in episodes.items() if episode.get('audio')}
        self.assertEqual(len(items), len(playable))
        self.assertEqual(channel.findtext(f'{{{ITUNES}}}owner/{{{ITUNES}}}email'), 'podcasts@robertmelton.com')
        self.assertEqual(channel.find(f'{{{ATOM}}}link').get('href'), 'https://trendingnotpeak.com/feed.xml')
        categories = channel.findall(f'{{{ITUNES}}}category')
        self.assertEqual([(category.get('text'), [child.get('text') for child in category])
                          for category in categories], [('Technology', []), ('News', ['Tech News'])])
        license_tag = channel.find(f'{{{PODCAST}}}license')
        self.assertEqual(license_tag.text, 'CC BY 4.0')
        self.assertEqual(license_tag.get('url'), 'https://creativecommons.org/licenses/by/4.0/')
        self.assertEqual([item.findtext('link') for item in items],
                         [f'https://trendingnotpeak.com/{day.replace("-", "/")}/' for day in
                          sorted(playable, key=lambda day: self.podcast['publications'][day], reverse=True)])
        for item in items:
            day = item.findtext('link').rstrip('/').rsplit('/', 3)[-3:]
            day = '-'.join(day)
            episode = playable[day]
            self.assertEqual(item.findtext(f'{{{ITUNES}}}author'), self.podcast['author'])
            self.assertEqual(item.find('enclosure').attrib,
                             {'url': episode['audio']['url'], 'length': str(episode['audio']['bytes']),
                              'type': 'audio/mpeg'})
            audio = episode['audio']
            name = audio['url'].rsplit('/', 1)[-1]
            self.assertEqual(audio['url'], f"{self.site['base_url']}/audio/{name}")
            self.assertTrue(name.startswith(f'trending-not-peak-{day}-') and name.endswith('.mp3'))
            media = (OUT / 'audio' / name).read_bytes()
            self.assertEqual(len(media), audio['bytes'])
            self.assertEqual(hashlib.sha256(media).hexdigest(), audio['sha256'])
            self.assertEqual(parsedate_to_datetime(item.findtext('pubDate')),
                             datetime.fromisoformat(self.podcast['publications'][day].replace('Z', '+00:00'))
                             .replace(microsecond=0))
            chapter_url = f'{self.site["base_url"]}/chapters/{day}.json'
            transcript_url = f'{self.site["base_url"]}/transcripts/{day}.txt'
            self.assertEqual(item.find(f'{{{PODCAST}}}chapters').get('url'), chapter_url)
            self.assertIsNone(item.find(f'{{{PODCAST}}}transcript'))
            for path in (f'chapters/{day}.json', f'transcripts/{day}.txt'):
                self.assertTrue((OUT / path).is_file())
            self.assertIn(f'href="{transcript_url}"', item.findtext('description'))
        for page in OUT.rglob('*.html'):
            self.assertIn('rel="alternate" type="application/rss+xml"', page.read_text())
            self.assertIn('>Podcast RSS</a>', page.read_text())

    def test_guid_and_publication_time_survive_rebuild_and_host_move(self):
        old = self.feed().find('channel/item')
        migrated = dict(self.site, base_url='https://new.trendingnotpeak.com')
        changed = copy.deepcopy(self.episode)
        changed['title'] = 'A corrected title & an updated audio file'
        changed['audio']['url'] = 'https://media.trendingnotpeak.com/revision.mp3'
        new = self.feed([changed], site=migrated).find('channel/item')
        self.assertEqual(old.findtext('guid'), new.findtext('guid'))
        self.assertEqual(old.findtext('pubDate'), new.findtext('pubDate'))
        self.assertEqual(old.find('guid').get('isPermaLink'), 'false')

    def test_youtube_can_import_either_description_without_truncation(self):
        for item in ET.parse(OUT / 'feed.xml').findall('channel/item'):
            for name in ('description', f'{{{CONTENT}}}encoded'):
                with self.subTest(episode=item.findtext('title'), field=name):
                    notes = item.findtext(name)
                    self.assertLessEqual(len(notes.encode('utf-8')), 5000)
                    self.assertIn('synthetic narration', notes)
                    self.assertIn('Full transcript', notes)

    def test_long_copy_preserves_complete_links_and_disclosure(self):
        self.episode['intro'] = 'Very long introduction. ' * 300
        self.episode['outro'] = 'Very long closing. ' * 300
        self.episode['stories'][0]['title'] = 'A & B < C 🎙' * 500
        item = self.feed().find('channel/item')
        for name in ('description', f'{{{CONTENT}}}encoded'):
            notes = item.findtext(name)
            self.assertLessEqual(len(notes.encode('utf-8')), 5000)
            self.assertIn('synthetic narration', notes)
            html = ET.fromstring('<root>' + notes + '</root>')
            links = html.findall('ul/li/a')
            self.assertEqual([a.get('href') for a in links],
                             [item.findtext('link') + f'#{i}' for i in range(1, 21)])
            self.assertTrue(links[0].text.startswith('01 · A & B < C 🎙'))
            self.assertTrue(links[0].text.endswith('…'))
            self.assertIn(self.episode['stories'][1]['title'], links[1].text)
            self.assertIn('https://trendingnotpeak.com/transcripts/2026-10-29.txt',
                          [a.get('href') for a in html.iter('a')])

    def test_source_links_still_require_https(self):
        self.episode['stories'][0]['sources'][0]['url'] = 'http://media.test/insecure'
        with self.assertRaisesRegex(ValueError, 'HTTPS'):
            self.feed()

    def test_notes_keep_sources_and_exclude_unknown_private_fields(self):
        self.episode['internal_notes'] = 'DO_NOT_PUBLISH_SENTINEL'
        self.episode['stories'][0]['raw_article'] = 'DO_NOT_PUBLISH_SENTINEL'
        self.episode['title'] = 'AI & tools <today>'
        root = self.feed()
        xml = ET.tostring(root).decode()
        self.assertNotIn('DO_NOT_PUBLISH_SENTINEL', xml)
        self.assertEqual(root.findtext('channel/item/title'), 'AI & tools <today>')
        notes = root.findtext(f'channel/item/{{{CONTENT}}}encoded')
        self.assertIn('https://trendingnotpeak.com/2026/10/29/#1', notes)
        self.assertIn('https://odysseysbench.com/v2', (OUT / '2026/10/29/index.html').read_text())
        self.assertIn('synthetic narration', notes)

    def test_every_story_links_to_its_public_detail_anchor(self):
        raw = (OUT / 'feed.xml').read_text()
        root = ET.fromstring(raw)
        items = root.findall('channel/item')
        self.assertEqual(raw.count('<![CDATA['), 2 * len(items))
        for item in items:
            episode_url = item.findtext('link')
            day = '-'.join(episode_url.rstrip('/').rsplit('/', 3)[-3:])
            episode = json.loads((ROOT / f'episodes/{day}.json').read_text())
            page = (OUT / day.replace('-', '/') / 'index.html').read_text()
            for tag in ('description', f'{{{CONTENT}}}encoded'):
                notes = ET.fromstring('<root>' + item.findtext(tag) + '</root>')
                links = notes.findall('ul/li/a')
                self.assertEqual(len(links), len(episode['stories']))
                for number, (link, story) in enumerate(zip(links, episode['stories']), 1):
                    self.assertEqual(link.get('href'), f'{episode_url}#{number}')
                    expected = f'{number:02d} · {story["title"]}'
                    if link.text != expected:
                        self.assertTrue(link.text.endswith('…') and expected.startswith(link.text[:-1]))
                        self.assertGreater(len(link.text), len('01 · …'))
            self.assertEqual(item.findtext('description'), item.findtext(f'{{{CONTENT}}}encoded'))
            for number in range(1, len(episode['stories']) + 1):
                self.assertIn(f'id="{number}"', page)

    def test_reading_editions_are_omitted_and_empty_feed_is_rejected(self):
        reading = dict(self.episode, audio=None, date='2026-10-28')
        self.assertEqual(len(self.feed([self.episode, reading]).findall('channel/item')), 1)
        with self.assertRaisesRegex(ValueError, 'at least one audio'):
            self.feed([reading])

    def test_bad_publication_and_enclosure_cannot_build(self):
        for value in ('2026-10-30T02:05:59', 'not-a-date'):
            with self.subTest(publication=value), self.assertRaises(ValueError):
                self.feed(podcast=dict(self.podcast, publications={'2026-10-29': value}))
        for field, value in (('url', 'https://user:secret@example.com/audio.mp3'), ('url', 'http://media.test/audio.mp3'),
                             ('bytes', 0), ('duration_seconds', float('nan'))):
            changed = copy.deepcopy(self.episode)
            changed['audio'][field] = value
            with self.subTest(field=field, value=value), self.assertRaises(ValueError):
                self.feed([changed])
        with self.assertRaisesRegex(ValueError, 'unique enclosure'):
            self.feed([self.episode, self.episode])

    def test_synthetic_narration_is_disclosed_in_show_and_episode(self):
        root = self.feed()
        self.assertIn('synthetic narration', root.findtext('channel/description'))
        self.assertIn('synthetic narration', root.findtext('channel/item/description'))
        with self.assertRaisesRegex(ValueError, 'Show metadata'):
            self.feed(site=dict(self.site, description='A daily technology show.'))
        plain = self.feed([dict(self.episode, intro='This is Trending Not Peak.')])
        self.assertIn('synthetic narration', plain.findtext('channel/item/description'))

    def test_cover_and_chapters_match_the_actual_episode(self):
        self.assertEqual(validate_cover((OUT / 'assets/cover.png').read_bytes()), (3000, 3000))
        chapters = json.loads((OUT / 'chapters/2026-10-29.json').read_text())
        validate_chapters(chapters, self.episode)
        self.assertEqual(len(chapters['chapters']), 23)
        self.assertEqual(chapters['chapters'][11]['title'], 'Thanks to Intelligrit')
        self.assertEqual([c['title'] for i, c in enumerate(chapters['chapters']) if i not in (0, 11, 22)], [s['title'] for s in self.episode['stories']])
        chapters['chapters'][-1]['startTime'] = self.episode['audio']['duration_seconds'] + 1
        with self.assertRaisesRegex(ValueError, 'within the audio'):
            validate_chapters(chapters, self.episode)


if __name__ == '__main__':
    unittest.main()
