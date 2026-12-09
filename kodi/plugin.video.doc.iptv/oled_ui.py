import json
import urllib.error
import urllib.parse
import urllib.request

import xbmc
import xbmcaddon
import xbmcgui

ACTION_PREVIOUS_MENU = 10
ACTION_NAV_BACK = 92
ACTION_MOVE_LEFT = 1
ACTION_MOVE_RIGHT = 2
ACTION_MOVE_UP = 3
ACTION_MOVE_DOWN = 4
ACTION_PAGE_UP = 5
ACTION_PAGE_DOWN = 6
ACTION_MOUSE_MOVE = 107

BTN_LIVE = 201
BTN_MOVIES = 202
BTN_SERIES = 203
BTN_SEARCH = 204
BTN_GENRES = 205
BTN_NSFW = 206
BTN_SETTINGS = 207
BTN_CLOSE = 208

BTN_PREV = 301
BTN_NEXT = 302
BTN_TOP_GENRES = 303
BTN_TOP_SEARCH = 304

GRID_PANEL = 500

IMG_INSPECTOR = 401
LBL_INSPECTOR_TITLE = 402
LBL_INSPECTOR_META = 403
TXT_INSPECTOR_DESC = 404

BTN_PLAY = 601
BTN_SECONDARY = 602
BTN_FAVORITE = 603

LBL_SIDEBAR_STATUS = 101
LBL_HEADER_TITLE = 102
LBL_HEADER_SUB = 103


class OledHomeWindow(xbmcgui.WindowXML):
    def __init__(self, *args, **kwargs):
        self.addon = xbmcaddon.Addon()
        self.addon_icon = self.addon.getAddonInfo('icon')
        self.addon_fanart = self.addon.getAddonInfo('fanart')
        self.mode = 'live'  # live | movies | series | nsfw_movies | nsfw_series
        self.genre = ''
        self.search = ''
        self.page = 1
        self.total = 0
        self.items = []
        self.genres = []
        self.selected_idx = -1
        self.status_cache = None
        self._initialized = False

    def _server_url(self):
        return (self.addon.getSetting('server_url') or 'http://127.0.0.1:7000').strip().rstrip('/')

    def _token(self):
        return (self.addon.getSetting('admin_token') or '').strip()

    def _page_size(self):
        try:
            # Keep multiples of 4 so the 4-column grid stays balanced
            val = int(float(self.addon.getSetting('page_size') or '48'))
            return max(24, min(96, (val // 4) * 4))
        except Exception:
            return 48

    def _show_nsfw(self):
        return (self.addon.getSetting('show_nsfw') or 'false').lower() == 'true'

    def _request(self, path, params=None, method='GET', body=None, timeout=15):
        base = self._server_url()
        qs = ''
        if params:
            clean = {k: str(v) for k, v in params.items() if v is not None and v != ''}
            if clean:
                qs = '?' + urllib.parse.urlencode(clean)
        url = '{}{}{}'.format(base, path, qs)
        headers = {'Accept': 'application/json', 'User-Agent': 'Kodi-DocM3U-OLED/1.1'}
        token = self._token()
        if token:
            headers['X-Admin-Token'] = token
        data = None
        if body is not None:
            data = json.dumps(body).encode('utf-8')
            headers['Content-Type'] = 'application/json'

        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode('utf-8', errors='replace'))
        except urllib.error.HTTPError as err:
            msg = 'Set ADMIN_TOKEN in Add-on Settings' if err.code == 401 else 'HTTP {}'.format(err.code)
            xbmcgui.Dialog().notification('Doc M3U IPTV', msg, xbmcgui.NOTIFICATION_ERROR, 4000)
            return None
        except Exception as err:
            xbmcgui.Dialog().notification('Doc M3U IPTV', 'Server unreachable: {}'.format(err), xbmcgui.NOTIFICATION_ERROR, 4500)
            return None

    def _play_url(self, kind, spec):
        base = self._server_url()
        passwd = urllib.parse.quote(self._token() or 'local', safe='')
        return '{}/{}/local/{}/{}'.format(base, kind, passwd, urllib.parse.quote(str(spec), safe='.'))

    def onInit(self):
        if self._initialized:
            return
        self._initialized = True
        self._refresh_status()
        self._load_catalog()

    def _refresh_status(self):
        self.getControl(BTN_NSFW).setVisible(self._show_nsfw())
        data = self._request('/api/status', timeout=6)
        self.status_cache = data
        if not data:
            self.getControl(LBL_SIDEBAR_STATUS).setLabel('Offline — Check Settings')
            return
        surf = data.get('surfacing') or {}
        live_n = surf.get('liveChannels', 0)
        movies_n = surf.get('movies', 0)
        series_n = surf.get('series', 0)
        total_n = surf.get('totalItems', 0)

        self.getControl(LBL_SIDEBAR_STATUS).setLabel('Online • {:,} items'.format(total_n))
        self.getControl(BTN_LIVE).setLabel('Live TV ({:,})'.format(live_n))
        self.getControl(BTN_MOVIES).setLabel('Movies ({:,})'.format(movies_n))
        self.getControl(BTN_SERIES).setLabel('TV Shows ({:,})'.format(series_n))

    def _mode_title(self):
        labels = {
            'live': 'Live TV',
            'movies': 'Movies',
            'series': 'TV Shows',
            'nsfw_movies': 'NSFW Movies',
            'nsfw_series': 'NSFW TV Shows',
        }
        base = labels.get(self.mode, 'Catalog')
        if self.search:
            return '{} — Search: "{}"'.format(base, self.search)
        if self.genre:
            return '{} — {}'.format(base, self.genre)
        return '{} — All'.format(base)

    def _load_catalog(self):
        self.getControl(LBL_HEADER_TITLE).setLabel(self._mode_title())
        self.getControl(LBL_HEADER_SUB).setLabel('Loading...')
        page_size = self._page_size()

        if self.mode == 'live':
            data = self._request('/api/channels', {
                'genre': self.genre,
                'search': self.search,
                'page': self.page,
                'pageSize': page_size,
            })
        else:
            data = self._request('/api/vod/browse', {
                'catalog': self.mode,
                'genre': self.genre,
                'search': self.search,
                'page': self.page,
                'pageSize': page_size,
            })

        panel = self.getControl(GRID_PANEL)
        panel.reset()
        self.items = []
        self.selected_idx = -1

        if not data:
            self.getControl(LBL_HEADER_SUB).setLabel('Could not load catalog — check Server URL in Settings')
            return

        self.items = data.get('items') or []
        self.total = int(data.get('total') or 0)
        self.genres = data.get('genres') or []

        total_pages = max(1, (self.total + page_size - 1) // page_size)
        if self.page > total_pages:
            self.page = total_pages
            self._load_catalog()
            return

        self.getControl(LBL_HEADER_SUB).setLabel(
            'Page {} of {} • {:,} total'.format(self.page, total_pages, self.total)
        )

        list_items = []
        for idx, item in enumerate(self.items):
            if self.mode == 'live':
                prefix = '★ ' if item.get('isFavorite') else ''
                label = '{}{}'.format(prefix, item.get('name') or 'Channel')
                meta_parts = []
                if item.get('bestResolution'):
                    meta_parts.append(str(item['bestResolution']))
                if item.get('bestLatencyMs') is not None:
                    meta_parts.append('{}ms'.format(item['bestLatencyMs']))
                if item.get('group'):
                    meta_parts.append(str(item['group']))
                label2 = ' • '.join(meta_parts)
                thumb = item.get('logo') or self.addon_icon
            else:
                label = item.get('name') or 'Untitled'
                meta_parts = []
                if item.get('year'):
                    meta_parts.append(str(item['year']))
                if item.get('rating'):
                    meta_parts.append('★ {}'.format(item['rating']))
                if item.get('group'):
                    meta_parts.append(str(item['group']))
                label2 = ' • '.join(meta_parts)
                thumb = item.get('poster') or self.addon_icon

            li = xbmcgui.ListItem(label=label, label2=label2)
            li.setArt({'thumb': thumb, 'icon': thumb, 'poster': thumb})
            li.setProperty('idx', str(idx))
            list_items.append(li)

        panel.addItems(list_items)
        if list_items:
            self._update_inspector(0)
            self.setFocusId(GRID_PANEL)
        else:
            self.getControl(LBL_INSPECTOR_TITLE).setLabel('No matching items')
            self.getControl(LBL_INSPECTOR_META).setLabel('')
            self.getControl(TXT_INSPECTOR_DESC).setText('Try clearing your genre filter or searching a different keyword.')
            self.getControl(BTN_PLAY).setVisible(False)
            self.getControl(BTN_SECONDARY).setVisible(False)
            self.getControl(BTN_FAVORITE).setVisible(False)

    def _current_item(self):
        try:
            panel = self.getControl(GRID_PANEL)
            pos = panel.getSelectedPosition()
            if 0 <= pos < len(self.items):
                return pos, self.items[pos]
        except Exception:
            pass
        if 0 <= self.selected_idx < len(self.items):
            return self.selected_idx, self.items[self.selected_idx]
        return -1, None

    def _update_inspector(self, idx):
        if idx < 0 or idx >= len(self.items):
            return
        self.selected_idx = idx
        item = self.items[idx]

        if self.mode == 'live':
            name = item.get('name') or 'Channel'
            thumb = item.get('logo') or self.addon_icon
            streams = item.get('streams') or []
            bits = []
            if item.get('bestResolution'):
                bits.append(str(item['bestResolution']))
            if item.get('bestVideoCodec'):
                bits.append(str(item['bestVideoCodec']))
            if item.get('bestLatencyMs') is not None:
                bits.append('{}ms'.format(item['bestLatencyMs']))
            bits.append('{} mirror{}'.format(len(streams), '' if len(streams) == 1 else 's'))

            self.getControl(IMG_INSPECTOR).setImage(thumb)
            self.getControl(LBL_INSPECTOR_TITLE).setLabel(name)
            self.getControl(LBL_INSPECTOR_META).setLabel(' • '.join(bits))
            desc_lines = [
                'Group: {}'.format(item.get('group') or 'General'),
                'Protocol: {}'.format(item.get('bestSourceType') or 'live'),
            ]
            if item.get('isFavorite'):
                desc_lines.append('Status: ★ Pinned Favorite')
            desc_lines.append('')
            desc_lines.append('Press "Live EPG / Mirrors" to view Now/Next guide or switch backup mirrors.')
            self.getControl(TXT_INSPECTOR_DESC).setText('\n'.join(desc_lines))
            self.getControl(BTN_PLAY).setLabel('Play Live Channel')
            self.getControl(BTN_PLAY).setVisible(True)
            self.getControl(BTN_SECONDARY).setLabel('Live EPG / Mirrors')
            self.getControl(BTN_SECONDARY).setVisible(True)
            self.getControl(BTN_FAVORITE).setLabel('Unpin Favorite' if item.get('isFavorite') else 'Pin Favorite')
            self.getControl(BTN_FAVORITE).setVisible(True)
        else:
            is_series = 'series' in self.mode
            name = item.get('name') or 'Untitled'
            thumb = item.get('poster') or self.addon_icon
            bits = []
            if item.get('year'):
                bits.append(str(item['year']))
            if item.get('rating'):
                bits.append('★ {}'.format(item['rating']))
            if item.get('group'):
                bits.append(str(item['group']))

            self.getControl(IMG_INSPECTOR).setImage(thumb)
            self.getControl(LBL_INSPECTOR_TITLE).setLabel(name)
            self.getControl(LBL_INSPECTOR_META).setLabel(' • '.join(bits))
            self.getControl(TXT_INSPECTOR_DESC).setText(
                'Category: {}\n\nPress {} to {}.'.format(
                    item.get('group') or ('TV Shows' if is_series else 'Movies'),
                    'Browse Episodes' if is_series else 'Play Movie',
                    'pick a season & episode' if is_series else 'start playback with automatic mirror failover',
                )
            )
            self.getControl(BTN_PLAY).setLabel('Browse Episodes' if is_series else 'Play Movie')
            self.getControl(BTN_PLAY).setVisible(True)
            self.getControl(BTN_SECONDARY).setVisible(False)
            self.getControl(BTN_FAVORITE).setVisible(False)

    def _play_selected(self):
        _, item = self._current_item()
        if not item:
            return

        if self.mode == 'live':
            streams = item.get('streams') or []
            if not streams:
                return
            url = self._play_url('live', '{}.m3u8'.format(streams[0]['id']))
            li = xbmcgui.ListItem(label=item.get('name') or 'Live TV', path=url)
            li.setArt({'thumb': item.get('logo') or self.addon_icon, 'icon': item.get('logo') or self.addon_icon})
            xbmc.Player().play(url, li)
            return

        if 'series' in self.mode:
            self._open_series_picker(item)
            return

        url = self._play_url('movie', '{}.mp4'.format(item['id']))
        li = xbmcgui.ListItem(label=item.get('name') or 'Movie', path=url)
        li.setArt({'thumb': item.get('poster') or self.addon_icon, 'poster': item.get('poster') or self.addon_icon})
        xbmc.Player().play(url, li)

    def _open_series_picker(self, item):
        series_id = item.get('id', '')
        title = item.get('name') or 'TV Show'
        xbmcgui.Dialog().notification(title, 'Loading seasons & episodes...', xbmcgui.NOTIFICATION_INFO, 2000)
        data = self._request('/api/vod/series/{}'.format(urllib.parse.quote(series_id, safe='')), timeout=25)
        meta = (data or {}).get('meta')
        videos = (meta or {}).get('videos') or []
        if not videos:
            xbmcgui.Dialog().notification(title, 'No episodes available from portal', xbmcgui.NOTIFICATION_WARNING, 3500)
            return

        if meta.get('description'):
            self.getControl(TXT_INSPECTOR_DESC).setText(meta['description'])

        seasons = {}
        for ep in videos:
            s = int(ep.get('season') if ep.get('season') is not None else 1)
            seasons.setdefault(s, []).append(ep)

        season_nums = sorted(seasons.keys())
        chosen_season = season_nums[0]
        if len(season_nums) > 1:
            labels = [
                'Season {} ({} episodes)'.format(s, len(seasons[s])) if s > 0 else 'Specials ({} episodes)'.format(len(seasons[s]))
                for s in season_nums
            ]
            pick = xbmcgui.Dialog().select('{} — Choose Season'.format(title), labels)
            if pick < 0:
                return
            chosen_season = season_nums[pick]

        eps = seasons[chosen_season]
        ep_labels = []
        for ep in eps:
            e_num = int(ep.get('episode') if ep.get('episode') is not None else 0)
            ep_labels.append('S{:02d}E{:02d} — {}'.format(chosen_season, e_num, ep.get('title') or 'Episode {}'.format(e_num)))

        ep_pick = xbmcgui.Dialog().select('{} — Season {}'.format(title, chosen_season), ep_labels)
        if ep_pick < 0:
            return
        chosen = eps[ep_pick]
        ep_id = chosen['id']
        if ':' in ep_id:
            ext = ep_id.rsplit(':', 1)[-1]
        elif '_' in ep_id:
            ext = ep_id.rsplit('_', 1)[-1]
        else:
            ext = 'mp4'
        if not ext.isalnum() or len(ext) > 5:
            ext = 'mp4'
        url = self._play_url('series', '{}.{}'.format(ep_id, ext))
        li = xbmcgui.ListItem(label=ep_labels[ep_pick], path=url)
        li.setArt({'thumb': chosen.get('thumbnail') or item.get('poster') or self.addon_icon})
        xbmc.Player().play(url, li)

    def _secondary_action(self):
        _, item = self._current_item()
        if not item or self.mode != 'live':
            return
        ch_id = item.get('id', '')
        title = item.get('name') or 'Channel'
        streams = item.get('streams') or []

        # Fetch Live EPG into the Inspector panel immediately
        epg_data = self._request('/api/channels/{}/epg'.format(urllib.parse.quote(ch_id, safe='')), timeout=6)
        epg = (epg_data or {}).get('epg')
        def _fmt_time(raw):
            text = str(raw or '').strip()
            return text[11:16] if 'T' in text and len(text) >= 16 else text

        lines = []
        if epg and epg.get('now'):
            n = epg['now']
            span = ' ({}–{} UTC)'.format(_fmt_time(n.get('start')), _fmt_time(n.get('end'))) if n.get('start') and n.get('end') else ''
            lines.append('[COLOR FF34D399]NOW:[/COLOR] {}{}'.format(n.get('title', ''), span))
            if n.get('description'):
                lines.append(n['description'])
        if epg and epg.get('next'):
            nx = epg['next']
            span = ' ({}–{} UTC)'.format(_fmt_time(nx.get('start')), _fmt_time(nx.get('end'))) if nx.get('start') and nx.get('end') else ''
            lines.append('\n[COLOR FF38BDF8]NEXT:[/COLOR] {}{}'.format(nx.get('title', ''), span))
        if not lines:
            lines.append('No live EPG data returned for this channel.')
        self.getControl(TXT_INSPECTOR_DESC).setText('\n'.join(lines))

        if len(streams) > 1:
            opts = ['Keep EPG View']
            for s in streams:
                bits = [x for x in [s.get('resolution'), s.get('videoCodec'), '{}ms'.format(s['latencyMs']) if s.get('latencyMs') is not None else None] if x]
                suffix = ' ({})'.format(' • '.join(bits)) if bits else ''
                opts.append('Play Mirror: {}{}'.format(s.get('rawName', 'Mirror'), suffix))
            pick = xbmcgui.Dialog().select('{} — Live Mirrors'.format(title), opts)
            if pick > 0:
                chosen = streams[pick - 1]
                url = self._play_url('live', '{}.m3u8'.format(chosen['id']))
                # Pass a ListItem so the OSD shows the mirror name instead of the raw playback URL
                li = xbmcgui.ListItem(label=opts[pick], path=url)
                logo = item.get('logo') or self.addon_icon
                li.setArt({'icon': logo, 'thumb': logo, 'poster': logo})
                li.setProperty('IsPlayable', 'true')
                xbmc.Player().play(url, li)

    def _toggle_favorite(self):
        _, item = self._current_item()
        if not item or self.mode != 'live':
            return
        next_fav = not bool(item.get('isFavorite'))
        res = self._request(
            '/api/channels/{}/favorite'.format(urllib.parse.quote(item['id'], safe='')),
            method='POST',
            body={'favorite': next_fav},
        )
        if res is not None:
            xbmcgui.Dialog().notification(
                item.get('name') or 'Live TV',
                'Pinned to favorites ★' if next_fav else 'Removed from favorites',
                xbmcgui.NOTIFICATION_INFO,
                2500,
            )
            self._load_catalog()

    def _prompt_search(self):
        kb = xbmc.Keyboard(self.search, 'Search {}'.format(self._mode_title().split(' — ')[0]))
        kb.doModal()
        if kb.isConfirmed():
            self.search = kb.getText().strip()
            self.page = 1
            self._load_catalog()

    def _prompt_genre(self):
        if not self.genres:
            xbmcgui.Dialog().notification('Doc M3U IPTV', 'No genres available for this catalog', xbmcgui.NOTIFICATION_INFO, 2500)
            return
        choices = ['All Genres'] + list(self.genres)
        pick = xbmcgui.Dialog().select('Filter by Genre', choices)
        if pick < 0:
            return
        self.genre = '' if pick == 0 else choices[pick]
        self.search = ''
        self.page = 1
        self._load_catalog()

    def _prompt_nsfw(self):
        if not self._show_nsfw():
            xbmcgui.Dialog().notification('Doc M3U IPTV', 'Enable "Show NSFW" in Add-on Settings first', xbmcgui.NOTIFICATION_INFO, 3500)
            return
        pick = xbmcgui.Dialog().select('NSFW Catalogs', ['NSFW Movies', 'NSFW TV Shows'])
        if pick == 0:
            self.mode = 'nsfw_movies'
        elif pick == 1:
            self.mode = 'nsfw_series'
        else:
            return
        self.genre = ''
        self.search = ''
        self.page = 1
        self._load_catalog()

    def onClick(self, controlId):
        if controlId == BTN_LIVE:
            self.mode, self.genre, self.search, self.page = 'live', '', '', 1
            self._load_catalog()
        elif controlId == BTN_MOVIES:
            self.mode, self.genre, self.search, self.page = 'movies', '', '', 1
            self._load_catalog()
        elif controlId == BTN_SERIES:
            self.mode, self.genre, self.search, self.page = 'series', '', '', 1
            self._load_catalog()
        elif controlId in (BTN_SEARCH, BTN_TOP_SEARCH):
            self._prompt_search()
        elif controlId in (BTN_GENRES, BTN_TOP_GENRES):
            self._prompt_genre()
        elif controlId == BTN_NSFW:
            self._prompt_nsfw()
        elif controlId == BTN_SETTINGS:
            self.addon.openSettings()
            self._refresh_status()
            self._load_catalog()
        elif controlId == BTN_CLOSE:
            self.close()
        elif controlId == BTN_PREV:
            if self.page > 1:
                self.page -= 1
                self._load_catalog()
        elif controlId == BTN_NEXT:
            page_size = self._page_size()
            if self.page * page_size < self.total:
                self.page += 1
                self._load_catalog()
        elif controlId in (GRID_PANEL, BTN_PLAY):
            self._play_selected()
        elif controlId == BTN_SECONDARY:
            self._secondary_action()
        elif controlId == BTN_FAVORITE:
            self._toggle_favorite()

    def onAction(self, action):
        aid = action.getId()
        if aid in (ACTION_PREVIOUS_MENU, ACTION_NAV_BACK):
            if self.search or self.genre:
                self.search = ''
                self.genre = ''
                self.page = 1
                self._load_catalog()
                return
            self.close()
            return

        if aid in (ACTION_MOVE_LEFT, ACTION_MOVE_RIGHT, ACTION_MOVE_UP, ACTION_MOVE_DOWN, ACTION_PAGE_UP, ACTION_PAGE_DOWN, ACTION_MOUSE_MOVE):
            try:
                if self.getFocusId() == GRID_PANEL:
                    pos = self.getControl(GRID_PANEL).getSelectedPosition()
                    if pos != self.selected_idx and 0 <= pos < len(self.items):
                        self._update_inspector(pos)
            except Exception:
                pass


def launch_oled_ui():
    # Wait briefly for any plugin busy dialog to finish closing so Kodi activates WindowXML cleanly.
    xbmc.executebuiltin('Dialog.Close(busydialog,true)')
    xbmc.executebuiltin('Dialog.Close(busydialognocancel,true)')
    for _ in range(30):
        if not xbmc.getCondVisibility('Window.IsVisible(busydialog) | Window.IsVisible(busydialognocancel)'):
            break
        xbmc.sleep(50)
    xbmc.sleep(80)

    addon = xbmcaddon.Addon()
    addon_path = addon.getAddonInfo('path')
    win = OledHomeWindow('oled_home.xml', addon_path, 'Default', '1080i')
    win.doModal()
    del win
