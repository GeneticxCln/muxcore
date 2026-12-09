import json
import sys
import urllib.error
import urllib.parse
import urllib.request

import xbmc
import xbmcaddon
import xbmcgui
import xbmcplugin

ADDON = xbmcaddon.Addon()
IS_PLUGIN = len(sys.argv) > 1 and sys.argv[1].lstrip('-').isdigit()
HANDLE = int(sys.argv[1]) if IS_PLUGIN else -1
BASE_PLUGIN_URL = sys.argv[0]
ADDON_ICON = ADDON.getAddonInfo('icon')
ADDON_FANART = ADDON.getAddonInfo('fanart')


def use_oled_ui():
    return (ADDON.getSetting('use_oled_ui') or 'true').lower() == 'true'


def get_server_url():
    raw = (ADDON.getSetting('server_url') or 'http://127.0.0.1:7000').strip()
    return raw.rstrip('/')


def get_token():
    return (ADDON.getSetting('admin_token') or '').strip()


def get_page_size():
    try:
        val = int(float(ADDON.getSetting('page_size') or '48'))
        return max(24, min(96, val))
    except Exception:
        return 48


def fmt_epg_time(raw):
    text = str(raw or '').strip()
    if 'T' in text and len(text) >= 16:
        return text[11:16]
    return text


def show_nsfw():
    return (ADDON.getSetting('show_nsfw') or 'false').lower() == 'true'


def build_plugin_url(**kwargs):
    clean = {k: str(v) for k, v in kwargs.items() if v is not None and v != ''}
    return f'{BASE_PLUGIN_URL}?{urllib.parse.urlencode(clean)}'


def api_get(path, params=None, timeout=15):
    base = get_server_url()
    qs = f'?{urllib.parse.urlencode({k: v for k, v in (params or {}).items() if v is not None and v != ""})}' if params else ''
    url = f'{base}{path}{qs}'
    headers = {'Accept': 'application/json', 'User-Agent': 'Kodi-DocM3U-IPTV/1.0'}
    token = get_token()
    if token:
        headers['X-Admin-Token'] = token

    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode('utf-8', errors='replace'))
    except urllib.error.HTTPError as err:
        if err.code == 401:
            xbmcgui.Dialog().notification(
                'Doc M3U IPTV',
                'Authentication required — set ADMIN_TOKEN in Add-on Settings',
                xbmcgui.NOTIFICATION_ERROR,
                5000,
            )
        else:
            xbmcgui.Dialog().notification(
                'Doc M3U IPTV',
                f'Server returned HTTP {err.code}',
                xbmcgui.NOTIFICATION_ERROR,
                4000,
            )
        return None
    except Exception as err:
        xbmcgui.Dialog().notification(
            'Doc M3U IPTV',
            f'Cannot reach {base}: {err}',
            xbmcgui.NOTIFICATION_ERROR,
            5000,
        )
        return None


def set_video_meta(li, title, plot='', year=None, rating=None, genres=None, media_type='video', season=None, episode=None):
    try:
        tag = li.getVideoInfoTag()
        tag.setTitle(title)
        if plot:
            tag.setPlot(plot)
        if year:
            try:
                tag.setYear(int(year))
            except Exception:
                pass
        if rating:
            try:
                tag.setRating(float(rating))
            except Exception:
                pass
        if genres:
            tag.setGenres(list(genres))
        if media_type:
            tag.setMediaType(media_type)
        if season is not None:
            tag.setSeason(int(season))
        if episode is not None:
            tag.setEpisode(int(episode))
    except Exception:
        info = {'title': title}
        if plot:
            info['plot'] = plot
        if year:
            try:
                info['year'] = int(year)
            except Exception:
                pass
        if rating:
            try:
                info['rating'] = float(rating)
            except Exception:
                pass
        if genres:
            info['genre'] = ', '.join(genres)
        if media_type:
            info['mediatype'] = media_type
        if season is not None:
            info['season'] = int(season)
        if episode is not None:
            info['episode'] = int(episode)
        li.setInfo('video', info)


def add_dir(label, url, icon=None, fanart=None, plot=''):
    li = xbmcgui.ListItem(label=label)
    li.setArt({
        'icon': icon or ADDON_ICON,
        'thumb': icon or ADDON_ICON,
        'poster': icon or ADDON_ICON,
        'fanart': fanart or ADDON_FANART,
    })
    if plot:
        set_video_meta(li, label, plot=plot)
    xbmcplugin.addDirectoryItem(HANDLE, url, li, isFolder=True)


def list_home():
    xbmcplugin.setContent(HANDLE, 'videos')
    status = api_get('/api/status', timeout=6)
    surf = (status or {}).get('surfacing') or {}

    live_n = surf.get('liveChannels', 0)
    movies_n = surf.get('movies', 0)
    series_n = surf.get('series', 0)
    nsfw_m = surf.get('nsfwMovies', 0)
    nsfw_s = surf.get('nsfwSeries', 0)

    add_dir(f'Live TV ({live_n:,} channels)', build_plugin_url(action='live_list', page=1), plot='Browse all verified HD Live TV channels')
    add_dir('Live TV — Popular & Reliable', build_plugin_url(action='live_list', sort='popular', page=1), plot='Most watched & multi-mirror HD Live TV channels')
    add_dir('Live TV — By Country', build_plugin_url(action='live_facets', facet='countries'), plot='Browse Live TV channels by country')
    add_dir('Live TV — By Language', build_plugin_url(action='live_facets', facet='languages'), plot='Browse Live TV channels by language')
    add_dir('Live TV — Categories', build_plugin_url(action='live_facets', facet='categories'), plot='Browse Live TV by clean category (Sports, News, Movies...)')
    add_dir('Live TV — Raw Groups', build_plugin_url(action='live_genres'), plot='Browse Live TV by provider group')
    add_dir('Live TV — Search', build_plugin_url(action='live_search'), plot='Instant FTS5 search across Live TV channels')

    if movies_n > 0 or status is None:
        add_dir('Movies — Popular', build_plugin_url(action='vod_list', catalog='movies', sort='popular', page=1), plot='Top rated & widely available movies')
        add_dir('Movies — Recently Added', build_plugin_url(action='vod_list', catalog='movies', sort='newest', page=1), plot='Newest movies added to your portals')
        add_dir('Movies — By Genre', build_plugin_url(action='vod_facets', catalog='movies', facet='categories'), plot='Browse movies by clean genre')
        add_dir('Movies — By Country', build_plugin_url(action='vod_facets', catalog='movies', facet='countries'), plot='Browse movies by country')
        add_dir('Movies — By Language', build_plugin_url(action='vod_facets', catalog='movies', facet='languages'), plot='Browse movies by language')
        add_dir('Movies — By Year / Decade', build_plugin_url(action='vod_facets', catalog='movies', facet='decades'), plot='Browse movies by release era')
        add_dir(f'Movies — All ({movies_n:,})', build_plugin_url(action='vod_list', catalog='movies', page=1), plot='Browse all VOD movies A-Z')
        add_dir('Movies — Search', build_plugin_url(action='vod_search', catalog='movies'), plot='Instant FTS5 search across all movies')

    if series_n > 0 or status is None:
        add_dir('TV Shows — Popular', build_plugin_url(action='vod_list', catalog='series', sort='popular', page=1), plot='Top rated & widely available TV shows')
        add_dir('TV Shows — Recently Added', build_plugin_url(action='vod_list', catalog='series', sort='newest', page=1), plot='Newest TV shows added to your portals')
        add_dir('TV Shows — By Genre', build_plugin_url(action='vod_facets', catalog='series', facet='categories'), plot='Browse TV shows by clean genre')
        add_dir('TV Shows — By Country', build_plugin_url(action='vod_facets', catalog='series', facet='countries'), plot='Browse TV shows by country')
        add_dir('TV Shows — By Language', build_plugin_url(action='vod_facets', catalog='series', facet='languages'), plot='Browse TV shows by language')
        add_dir('TV Shows — By Year / Decade', build_plugin_url(action='vod_facets', catalog='series', facet='decades'), plot='Browse TV shows by release era')
        add_dir(f'TV Shows — All ({series_n:,})', build_plugin_url(action='vod_list', catalog='series', page=1), plot='Browse all TV shows A-Z')
        add_dir('TV Shows — Search', build_plugin_url(action='vod_search', catalog='series'), plot='Instant FTS5 search across all TV shows')

    if show_nsfw():
        if nsfw_m > 0:
            add_dir(f'NSFW Movies ({nsfw_m:,})', build_plugin_url(action='vod_list', catalog='nsfw_movies', page=1))
        if nsfw_s > 0:
            add_dir(f'NSFW TV Shows ({nsfw_s:,})', build_plugin_url(action='vod_list', catalog='nsfw_series', page=1))

    add_dir('Open Full-Screen OLED Interface', build_plugin_url(action='oled_ui'), plot='Launch the custom OLED sidebar app interface')
    add_dir('Add-on Settings', build_plugin_url(action='settings'), plot='Configure Server URL, ADMIN_TOKEN, and page size')
    xbmcplugin.endOfDirectory(HANDLE)


def list_live_genres():
    xbmcplugin.setContent(HANDLE, 'videos')
    data = api_get('/api/channels', {'page': 1, 'pageSize': 1})
    if not data:
        xbmcplugin.endOfDirectory(HANDLE, succeeded=False)
        return
    groups = data.get('groups') or []
    visible = [g for g in groups if not g.get('hidden')]
    if visible:
        for g in visible:
            name = g.get('group', '')
            cnt = g.get('channels', 0)
            add_dir(f'{name} ({cnt})', build_plugin_url(action='live_list', genre=name, page=1))
    else:
        for g in data.get('genres') or []:
            add_dir(g, build_plugin_url(action='live_list', genre=g, page=1))
    xbmcplugin.endOfDirectory(HANDLE)


def list_live_facets(facet='categories'):
    xbmcplugin.setContent(HANDLE, 'videos')
    data = api_get('/api/channels', {'page': 1, 'pageSize': 1})
    if not data:
        xbmcplugin.endOfDirectory(HANDLE, succeeded=False)
        return
    facets = data.get('facets') or {}
    if facet == 'countries':
        for c in facets.get('countries') or []:
            code = c.get('code', '')
            name = c.get('name', code)
            cnt = c.get('count', 0)
            add_dir(f'{name} [{code}] ({cnt:,})', build_plugin_url(action='live_list', country=code, sort='popular', page=1))
    elif facet == 'languages':
        for l in facets.get('languages') or []:
            name = l.get('name', '')
            cnt = l.get('count', 0)
            add_dir(f'{name} ({cnt:,})', build_plugin_url(action='live_list', language=name, sort='popular', page=1))
    else:
        for cat in facets.get('categories') or []:
            name = cat.get('name', '')
            cnt = cat.get('count', 0)
            add_dir(f'{name} ({cnt:,})', build_plugin_url(action='live_list', category=name, sort='popular', page=1))
    xbmcplugin.endOfDirectory(HANDLE)


def list_live_channels(genre='', category='', country='', language='', sort='', search='', page=1):
    xbmcplugin.setContent(HANDLE, 'videos')
    page_size = get_page_size()
    data = api_get('/api/channels', {
        'genre': genre,
        'category': category,
        'country': country,
        'language': language,
        'sort': sort,
        'search': search,
        'page': page,
        'pageSize': page_size,
    })
    if not data:
        xbmcplugin.endOfDirectory(HANDLE, succeeded=False)
        return

    items = data.get('items') or []
    total = int(data.get('total') or 0)

    for ch in items:
        streams = ch.get('streams') or []
        if not streams:
            continue
        best = streams[0]
        name = ch.get('name') or 'Channel'
        prefix = '★ ' if ch.get('isFavorite') else ''
        country_tag = f"[{ch.get('country')}] " if ch.get('country') else ''
        res_tag = f" [{ch.get('bestResolution')}]" if ch.get('bestResolution') else ''
        label = f'{prefix}{country_tag}{name}{res_tag}'

        meta_bits = [ch.get('category') or ch.get('group') or 'Live TV']
        if ch.get('countryName'):
            meta_bits.append(ch['countryName'])
        if ch.get('language'):
            meta_bits.append(ch['language'])
        if ch.get('bestResolution'):
            meta_bits.append(ch['bestResolution'])
        if ch.get('bestVideoCodec'):
            meta_bits.append(ch['bestVideoCodec'])
        if ch.get('bestLatencyMs') is not None:
            meta_bits.append(f"{ch['bestLatencyMs']}ms")
        meta_bits.append(f"{len(streams)} mirror{'s' if len(streams) != 1 else ''}")
        plot = ' • '.join(meta_bits)

        li = xbmcgui.ListItem(label=label)
        logo = ch.get('logo') or ADDON_ICON
        li.setArt({'icon': logo, 'thumb': logo, 'poster': logo, 'fanart': ADDON_FANART})
        li.setProperty('IsPlayable', 'true')
        set_video_meta(li, name, plot=plot, genres=[ch.get('category') or ch.get('group') or 'Live TV'], media_type='video')

        ctx = [
            ('Check Live EPG (Now / Next)', f"RunPlugin({build_plugin_url(action='show_epg', channel_id=ch['id'], title=name)})"),
        ]
        if len(streams) > 1:
            ctx.append(('Choose Backup Mirror...', f"RunPlugin({build_plugin_url(action='pick_mirror', channel_id=ch['id'], title=name)})"))
        li.addContextMenuItems(ctx)

        play_url = build_plugin_url(action='play_live', source_id=best['id'], title=name)
        xbmcplugin.addDirectoryItem(HANDLE, play_url, li, isFolder=False)

    if page * page_size < total:
        next_page = page + 1
        add_dir(
            f'Next Page ({next_page}) — {total:,} total →',
            build_plugin_url(
                action='live_list',
                genre=genre,
                category=category,
                country=country,
                language=language,
                sort=sort,
                search=search,
                page=next_page,
            ),
        )

    xbmcplugin.endOfDirectory(HANDLE)


def show_live_epg(channel_id, title):
    data = api_get(f'/api/channels/{urllib.parse.quote(channel_id, safe="")}/epg', timeout=6)
    epg = (data or {}).get('epg')
    if not epg or (not epg.get('now') and not epg.get('next')):
        xbmcgui.Dialog().notification(title or 'Live EPG', 'No live EPG available for this channel', xbmcgui.NOTIFICATION_INFO, 3500)
        return
    lines = []
    if epg.get('now'):
        n = epg['now']
        span = f" ({fmt_epg_time(n.get('start'))}–{fmt_epg_time(n.get('end'))} UTC)" if n.get('start') and n.get('end') else ''
        lines.append(f"[B]NOW:[/B] {n.get('title', '')}{span}")
        if n.get('description'):
            lines.append(n['description'])
    if epg.get('next'):
        nx = epg['next']
        span = f" ({fmt_epg_time(nx.get('start'))}–{fmt_epg_time(nx.get('end'))} UTC)" if nx.get('start') and nx.get('end') else ''
        lines.append(f"\n[B]NEXT:[/B] {nx.get('title', '')}{span}")
    xbmcgui.Dialog().textviewer(f'Live EPG — {title}', '\n'.join(lines))


def pick_live_mirror(channel_id, title):
    data = api_get('/api/channels', {'channelId': channel_id, 'page': 1, 'pageSize': 1})
    if data is None:
        return
    ch = next((c for c in data.get('items', []) if c.get('id') == channel_id), None)
    if not ch:
        data = api_get('/api/channels', {'search': title, 'page': 1, 'pageSize': 100})
        if data is None:
            return
        ch = next((c for c in data.get('items', []) if c.get('id') == channel_id), None)
    streams = (ch or {}).get('streams') or []
    if not streams:
        xbmcgui.Dialog().notification(title, 'No mirrors found', xbmcgui.NOTIFICATION_WARNING, 3000)
        return
    labels = []
    for s in streams:
        parts = []
        if s.get('resolution'):
            parts.append(str(s['resolution']))
        if s.get('videoCodec'):
            parts.append(str(s['videoCodec']))
        if s.get('latencyMs') is not None:
            parts.append('{}ms'.format(s['latencyMs']))
        suffix = ' ({})'.format(' • '.join(parts)) if parts else ''
        labels.append('{}{}'.format(s.get('rawName', 'Mirror'), suffix))
    choice = xbmcgui.Dialog().select(f'Select Mirror — {title}', labels)
    if choice >= 0:
        chosen = streams[choice]
        stream_url = build_xtream_play_url('live', f"{chosen['id']}.m3u8")
        # Pass a ListItem so the OSD shows the channel/mirror name instead of the raw playback URL
        li = xbmcgui.ListItem(label=labels[choice], path=stream_url)
        logo = (ch or {}).get('logo') or ADDON_ICON
        li.setArt({'icon': logo, 'thumb': logo, 'poster': logo, 'fanart': ADDON_FANART})
        li.setProperty('IsPlayable', 'true')
        xbmc.Player().play(stream_url, li)


def list_vod_genres(catalog):
    xbmcplugin.setContent(HANDLE, 'videos')
    data = api_get('/api/vod/browse', {'catalog': catalog, 'page': 1, 'pageSize': 1})
    if not data:
        xbmcplugin.endOfDirectory(HANDLE, succeeded=False)
        return
    for g in data.get('genres') or []:
        add_dir(g, build_plugin_url(action='vod_list', catalog=catalog, genre=g, page=1))
    xbmcplugin.endOfDirectory(HANDLE)


def list_vod_facets(catalog, facet='categories'):
    xbmcplugin.setContent(HANDLE, 'videos')
    data = api_get('/api/vod/browse', {'catalog': catalog, 'page': 1, 'pageSize': 1})
    if not data:
        xbmcplugin.endOfDirectory(HANDLE, succeeded=False)
        return
    facets = data.get('facets') or {}
    if facet == 'countries':
        for c in facets.get('countries') or []:
            code = c.get('code', '')
            name = c.get('name', code)
            cnt = c.get('count', 0)
            add_dir(f'{name} [{code}] ({cnt:,})', build_plugin_url(action='vod_list', catalog=catalog, country=code, sort='popular', page=1))
    elif facet == 'languages':
        for l in facets.get('languages') or []:
            name = l.get('name', '')
            cnt = l.get('count', 0)
            add_dir(f'{name} ({cnt:,})', build_plugin_url(action='vod_list', catalog=catalog, language=name, sort='popular', page=1))
    elif facet == 'decades':
        for d in facets.get('decades') or []:
            label = d.get('label', '')
            cnt = d.get('count', 0)
            add_dir(
                f'{label} ({cnt:,})',
                build_plugin_url(
                    action='vod_list',
                    catalog=catalog,
                    minYear=d.get('minYear', ''),
                    maxYear=d.get('maxYear', ''),
                    sort='popular',
                    page=1,
                ),
            )
    else:
        for cat in facets.get('categories') or []:
            name = cat.get('name', '')
            cnt = cat.get('count', 0)
            add_dir(f'{name} ({cnt:,})', build_plugin_url(action='vod_list', catalog=catalog, category=name, sort='popular', page=1))
    xbmcplugin.endOfDirectory(HANDLE)


def list_vod_items(catalog, genre='', category='', country='', language='', min_year='', max_year='', sort='', search='', page=1):
    is_series = 'series' in catalog
    xbmcplugin.setContent(HANDLE, 'tvshows' if is_series else 'movies')
    page_size = get_page_size()
    data = api_get('/api/vod/browse', {
        'catalog': catalog,
        'genre': genre,
        'category': category,
        'country': country,
        'language': language,
        'minYear': min_year,
        'maxYear': max_year,
        'sort': sort,
        'search': search,
        'page': page,
        'pageSize': page_size,
    })
    if not data:
        xbmcplugin.endOfDirectory(HANDLE, succeeded=False)
        return

    items = data.get('items') or []
    total = int(data.get('total') or 0)

    for item in items:
        name = item.get('name') or 'Untitled'
        year = item.get('year')
        rating = item.get('rating')
        group = item.get('group') or ''
        genres_list = item.get('genres') or ([group] if group else None)
        poster = item.get('poster') or ADDON_ICON

        bits = []
        if item.get('quality'):
            bits.append(item['quality'])
        if item.get('language'):
            bits.append(item['language'])
        if item.get('countryName'):
            bits.append(item['countryName'])
        if genres_list:
            bits.append(', '.join(genres_list[:2]))
        plot = ' • '.join(bits) if bits else group

        label = f'{name} ({year})' if year and str(year) not in name else name
        li = xbmcgui.ListItem(label=label)
        li.setArt({'icon': poster, 'thumb': poster, 'poster': poster, 'fanart': ADDON_FANART})
        set_video_meta(
            li,
            name,
            plot=plot,
            year=year,
            rating=rating,
            genres=genres_list,
            media_type='tvshow' if is_series else 'movie',
        )

        if is_series:
            url = build_plugin_url(action='series_seasons', series_id=item['id'], title=name, poster=poster)
            xbmcplugin.addDirectoryItem(HANDLE, url, li, isFolder=True)
        else:
            li.setProperty('IsPlayable', 'true')
            url = build_plugin_url(action='play_movie', movie_id=item['id'], title=name)
            xbmcplugin.addDirectoryItem(HANDLE, url, li, isFolder=False)

    if page * page_size < total:
        next_page = page + 1
        add_dir(
            f'Next Page ({next_page}) — {total:,} total →',
            build_plugin_url(
                action='vod_list',
                catalog=catalog,
                genre=genre,
                category=category,
                country=country,
                language=language,
                minYear=min_year,
                maxYear=max_year,
                sort=sort,
                search=search,
                page=next_page,
            ),
        )

    xbmcplugin.endOfDirectory(HANDLE)


def list_series_seasons(series_id, title='', poster=''):
    xbmcplugin.setContent(HANDLE, 'seasons')
    data = api_get(f'/api/vod/series/{urllib.parse.quote(series_id, safe="")}', timeout=25)
    meta = (data or {}).get('meta')
    if not meta:
        xbmcplugin.endOfDirectory(HANDLE, succeeded=False)
        return

    videos = meta.get('videos') or []
    seasons = {}
    for ep in videos:
        s = int(ep.get('season') if ep.get('season') is not None else 1)
        seasons.setdefault(s, []).append(ep)

    if not seasons:
        xbmcgui.Dialog().notification(title or 'TV Show', 'No episodes returned by portal', xbmcgui.NOTIFICATION_INFO, 3500)
        xbmcplugin.endOfDirectory(HANDLE)
        return

    art_poster = meta.get('poster') or poster or ADDON_ICON
    art_bg = meta.get('background') or ADDON_FANART

    # If only 1 season, jump directly to listing its episodes
    if len(seasons) == 1:
        only_season = next(iter(seasons.keys()))
        render_episodes(seasons[only_season], meta, art_poster, art_bg)
        return

    for s_num in sorted(seasons.keys()):
        eps = seasons[s_num]
        label = f'Season {s_num} ({len(eps)} episodes)' if s_num > 0 else f'Specials ({len(eps)} episodes)'
        li = xbmcgui.ListItem(label=label)
        li.setArt({'icon': art_poster, 'thumb': art_poster, 'poster': art_poster, 'fanart': art_bg})
        set_video_meta(li, label, plot=meta.get('description') or '', media_type='season', season=s_num)
        url = build_plugin_url(action='series_episodes', series_id=series_id, season=s_num, title=title, poster=art_poster)
        xbmcplugin.addDirectoryItem(HANDLE, url, li, isFolder=True)

    xbmcplugin.endOfDirectory(HANDLE)


def render_episodes(episodes, meta, art_poster, art_bg):
    xbmcplugin.setContent(HANDLE, 'episodes')
    for ep in episodes:
        s_num = int(ep.get('season') if ep.get('season') is not None else 1)
        e_num = int(ep.get('episode') if ep.get('episode') is not None else 0)
        ep_title = ep.get('title') or f'Episode {e_num}'
        label = f'S{s_num:02d}E{e_num:02d} — {ep_title}'
        thumb = ep.get('thumbnail') or art_poster

        li = xbmcgui.ListItem(label=label)
        li.setArt({'icon': thumb, 'thumb': thumb, 'poster': art_poster, 'fanart': art_bg})
        li.setProperty('IsPlayable', 'true')
        set_video_meta(
            li,
            ep_title,
            plot=ep.get('overview') or meta.get('description') or '',
            media_type='episode',
            season=s_num,
            episode=e_num,
        )
        play_url = build_plugin_url(action='play_episode', episode_id=ep['id'], title=label)
        xbmcplugin.addDirectoryItem(HANDLE, play_url, li, isFolder=False)
    xbmcplugin.endOfDirectory(HANDLE)


def list_series_episodes(series_id, season, title='', poster=''):
    data = api_get(f'/api/vod/series/{urllib.parse.quote(series_id, safe="")}', timeout=25)
    meta = (data or {}).get('meta')
    if not meta:
        xbmcplugin.endOfDirectory(HANDLE, succeeded=False)
        return
    target = int(season)
    eps = [ep for ep in (meta.get('videos') or []) if int(ep.get('season') if ep.get('season') is not None else 1) == target]
    art_poster = meta.get('poster') or poster or ADDON_ICON
    art_bg = meta.get('background') or ADDON_FANART
    render_episodes(eps, meta, art_poster, art_bg)


def build_xtream_play_url(kind, spec):
    base = get_server_url()
    passwd = urllib.parse.quote(get_token() or 'local', safe='')
    return f'{base}/{kind}/local/{passwd}/{urllib.parse.quote(str(spec), safe=".")}'


def resolve_play(url, title=''):
    li = xbmcgui.ListItem(label=title, path=url)
    li.setProperty('IsPlayable', 'true')
    xbmcplugin.setResolvedUrl(HANDLE, True, li)


def prompt_search(heading):
    kb = xbmc.Keyboard('', heading)
    kb.doModal()
    if not kb.isConfirmed():
        return None
    return kb.getText().strip()


def router():
    if not IS_PLUGIN:
        from oled_ui import launch_oled_ui
        launch_oled_ui()
        return

    raw_qs = sys.argv[2][1:] if len(sys.argv) > 2 and sys.argv[2].startswith('?') else ''
    params = dict(urllib.parse.parse_qsl(raw_qs))
    action = params.get('action', '')

    if action == 'oled_ui' or (not action and use_oled_ui()):
        # End the plugin directory FIRST so Kodi dismisses DialogBusy before WindowXML activates.
        xbmcplugin.endOfDirectory(HANDLE, succeeded=False, updateListing=False, cacheToDisc=False)
        xbmc.executebuiltin('Dialog.Close(busydialog,true)')
        xbmc.executebuiltin('Dialog.Close(busydialognocancel,true)')
        xbmc.executebuiltin('RunScript(plugin.video.doc.iptv)')
        return

    if not action:
        list_home()
    elif action == 'settings':
        xbmcplugin.endOfDirectory(HANDLE, succeeded=False, updateListing=False, cacheToDisc=False)
        ADDON.openSettings()
    elif action == 'live_genres':
        list_live_genres()
    elif action == 'live_facets':
        list_live_facets(params.get('facet', 'categories'))
    elif action == 'live_list':
        list_live_channels(
            genre=params.get('genre', ''),
            category=params.get('category', ''),
            country=params.get('country', ''),
            language=params.get('language', ''),
            sort=params.get('sort', ''),
            search=params.get('search', ''),
            page=max(1, int(params.get('page', '1'))),
        )
    elif action == 'live_search':
        q = prompt_search('Search Live TV Channels')
        if q:
            list_live_channels(search=q, page=1)
        else:
            xbmcplugin.endOfDirectory(HANDLE, succeeded=False)
    elif action == 'show_epg':
        show_live_epg(params.get('channel_id', ''), params.get('title', ''))
    elif action == 'pick_mirror':
        pick_live_mirror(params.get('channel_id', ''), params.get('title', ''))
    elif action == 'vod_genres':
        list_vod_genres(params.get('catalog', 'movies'))
    elif action == 'vod_facets':
        list_vod_facets(params.get('catalog', 'movies'), params.get('facet', 'categories'))
    elif action == 'vod_list':
        list_vod_items(
            catalog=params.get('catalog', 'movies'),
            genre=params.get('genre', ''),
            category=params.get('category', ''),
            country=params.get('country', ''),
            language=params.get('language', ''),
            min_year=params.get('minYear', ''),
            max_year=params.get('maxYear', ''),
            sort=params.get('sort', ''),
            search=params.get('search', ''),
            page=max(1, int(params.get('page', '1'))),
        )
    elif action == 'vod_search':
        catalog = params.get('catalog', 'movies')
        q = prompt_search('Search TV Shows' if 'series' in catalog else 'Search Movies')
        if q:
            list_vod_items(catalog=catalog, search=q, page=1)
        else:
            xbmcplugin.endOfDirectory(HANDLE, succeeded=False)
    elif action == 'series_seasons':
        list_series_seasons(
            params.get('series_id', ''),
            title=params.get('title', ''),
            poster=params.get('poster', ''),
        )
    elif action == 'series_episodes':
        list_series_episodes(
            params.get('series_id', ''),
            params.get('season', '1'),
            title=params.get('title', ''),
            poster=params.get('poster', ''),
        )
    elif action == 'play_live':
        resolve_play(build_xtream_play_url('live', f"{params.get('source_id', '')}.m3u8"), params.get('title', ''))
    elif action == 'play_movie':
        resolve_play(build_xtream_play_url('movie', f"{params.get('movie_id', '')}.mp4"), params.get('title', ''))
    elif action == 'play_episode':
        ep_id = params.get('episode_id', '')
        if ':' in ep_id:
            ext = ep_id.rsplit(':', 1)[-1]
        elif '_' in ep_id:
            ext = ep_id.rsplit('_', 1)[-1]
        else:
            ext = 'mp4'
        if not ext.isalnum() or len(ext) > 5:
            ext = 'mp4'
        resolve_play(build_xtream_play_url('series', f'{ep_id}.{ext}'), params.get('title', ''))
    else:
        list_home()


if __name__ == '__main__':
    router()
