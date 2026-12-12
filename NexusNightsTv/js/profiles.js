/**
 * NEXUSNIGHT TV - Local profiles
 * Account-free, device-scoped viewing profiles for the living-room app.
 * Strict ES5 for Samsung Tizen 5.0 / Chromium 63.
 */

(function(window) {
    'use strict';

    var STORAGE_KEY = 'nexusnight_tv_profiles_v1';
    var MAX_PROFILES = 2;

    // One portrait language: a deep tint, a warm edge, the initial in white.
    var PRESETS = [
        { id: 'ember', from: '#5B1620', to: '#B3202F' },
        { id: 'gilt', from: '#4A3714', to: '#D4AF6A' },
        { id: 'slate', from: '#182233', to: '#465C78' },
        { id: 'moss', from: '#14291C', to: '#3E6B4C' }
    ];

    function language() {
        return (window.NexusConfig && NexusConfig.getLanguage) ? NexusConfig.getLanguage() : 'ar';
    }

    function makeId() {
        var out = '';
        var alphabet = '0123456789abcdef';
        for (var i = 0; i < 16; i++) {
            out += alphabet.charAt(Math.floor(Math.random() * 16));
        }
        return out;
    }

    function presetFor(id) {
        for (var i = 0; i < PRESETS.length; i++) {
            if (PRESETS[i].id === id) return PRESETS[i];
        }
        return PRESETS[0];
    }

    function presetIdFor(profile, index) {
        var avatar = profile && typeof profile.avatar === 'string' ? profile.avatar : '';
        if (avatar.indexOf('preset:') === 0) {
            var id = avatar.substring(7);
            for (var i = 0; i < PRESETS.length; i++) {
                if (PRESETS[i].id === id) return id;
            }
        }
        return PRESETS[index % PRESETS.length].id;
    }

    function cleanName(value) {
        if (typeof value !== 'string') return '';
        var clean = value.replace(/\s+/g, ' ').trim();
        if (!clean) return '';
        return clean.substring(0, 24);
    }

    function normalize(profile, index) {
        var source = profile && typeof profile === 'object' ? profile : {};
        var name = cleanName(source.name) || (language() === 'ar' ? 'المشاهد' : 'Viewer');
        var prefs = Array.isArray(source.preferredProviders) ? source.preferredProviders : [];
        prefs = prefs.filter(function(id) {
            return typeof id === 'string' && /^[a-z0-9-]{2,40}$/.test(id);
        }).slice(0, 3);
        return {
            id: typeof source.id === 'string' && /^[a-zA-Z0-9._-]{1,64}$/.test(source.id) ? source.id : makeId(),
            name: name,
            avatar: 'preset:' + presetIdFor(source, index),
            preferredProviders: prefs,
            createdAt: source.createdAt || Date.now(),
            updatedAt: source.updatedAt || Date.now()
        };
    }

    window.NexusProfiles = {
        activeId: null,
        profiles: [],
        MAX_PROFILES: MAX_PROFILES,

        init: function() {
            this.profiles = this.load();
            this.updateNavChip();
            return this.profiles;
        },

        seed: function() {
            var ar = language() === 'ar';
            var now = Date.now();
            return {
                id: makeId(),
                name: ar ? 'المشاهد' : 'Viewer',
                avatar: 'preset:ember',
                preferredProviders: [],
                createdAt: now,
                updatedAt: now
            };
        },

        load: function() {
            var stored = null;
            try {
                var raw = window.localStorage.getItem(STORAGE_KEY);
                if (raw) stored = JSON.parse(raw);
            } catch (e) {
                stored = null;
            }

            var source = Array.isArray(stored) ? stored : [];
            var list = [];
            for (var i = 0; i < source.length && list.length < MAX_PROFILES; i++) {
                if (source[i] && typeof source[i] === 'object') {
                    list.push(normalize(source[i], list.length));
                }
            }
            if (!list.length) list.push(this.seed());
            this.save(list);
            return list;
        },

        save: function(list) {
            try {
                window.localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
            } catch (e) {
                console.warn('[NexusProfiles] Failed to save profiles:', e);
            }
        },

        all: function() {
            return this.profiles.slice();
        },

        active: function() {
            if (!this.activeId) return null;
            for (var i = 0; i < this.profiles.length; i++) {
                if (this.profiles[i].id === this.activeId) return this.profiles[i];
            }
            return null;
        },

        get: function(id) {
            for (var i = 0; i < this.profiles.length; i++) {
                if (this.profiles[i].id === id) return this.profiles[i];
            }
            return null;
        },

        avatarBackground: function(profile) {
            var index = 0;
            for (var i = 0; i < this.profiles.length; i++) {
                if (this.profiles[i].id === profile.id) { index = i; break; }
            }
            var preset = presetFor(presetIdFor(profile, index));
            return 'linear-gradient(140deg, ' + preset.from + ' 0%, ' + preset.to + ' 100%)';
        },

        avatarInitial: function(profile) {
            var name = (profile && profile.name) || '';
            var ch = name.replace(/^\s+/, '').charAt(0);
            return ch ? ch.toUpperCase() : '?';
        },

        /**
         * Progress and preferences are per profile. The base key is reused for
         * the first profile so existing viewers keep their watch history.
         */
        progressKey: function() {
            var base = (window.NexusConfig && NexusConfig.storage && NexusConfig.storage.watchProgress) || 'nexus_watch_progress';
            return this.activeId ? base + ':' + this.activeId : base;
        },

        migrateProgress: function(id) {
            var base = (window.NexusConfig && NexusConfig.storage && NexusConfig.storage.watchProgress) || 'nexus_watch_progress';
            var scoped = base + ':' + id;
            try {
                if (!window.localStorage.getItem(scoped) && window.localStorage.getItem(base)) {
                    window.localStorage.setItem(scoped, window.localStorage.getItem(base));
                }
            } catch (e) {
                console.warn('[NexusProfiles] Progress migration skipped:', e);
            }
        },

        requestHeaders: function() {
            var profile = this.active();
            if (!profile) return {};
            var headers = { 'X-Profile-Id': profile.id };
            if (profile.preferredProviders && profile.preferredProviders.length) {
                headers['X-Preferred-Providers'] = profile.preferredProviders.join(',');
            }
            return headers;
        },

        create: function(name) {
            if (this.profiles.length >= MAX_PROFILES) {
                var limit = language() === 'ar' ? 'الحد الأقصى ملفان على هذا الجهاز.' : 'This TV holds two profiles at most.';
                throw new Error(limit);
            }
            var clean = cleanName(name);
            if (!clean) {
                var invalid = language() === 'ar' ? 'اكتب اسمًا صالحًا للملف.' : 'Enter a valid profile name.';
                throw new Error(invalid);
            }
            var now = Date.now();
            var preset = PRESETS[this.profiles.length % PRESETS.length];
            var profile = {
                id: makeId(),
                name: clean,
                avatar: 'preset:' + preset.id,
                preferredProviders: [],
                createdAt: now,
                updatedAt: now
            };
            this.profiles.push(profile);
            this.save(this.profiles);
            return profile;
        },

        update: function(id, patch) {
            var profile = this.get(id);
            if (!profile) return null;
            patch = patch || {};
            if (patch.name !== undefined) {
                var clean = cleanName(patch.name);
                if (clean) profile.name = clean;
            }
            if (patch.avatar !== undefined && typeof patch.avatar === 'string') profile.avatar = patch.avatar;
            if (Array.isArray(patch.preferredProviders)) {
                profile.preferredProviders = patch.preferredProviders.filter(function(provider) {
                    return typeof provider === 'string' && /^[a-z0-9-]{2,40}$/.test(provider);
                }).slice(0, 3);
            }
            profile.updatedAt = Date.now();
            this.save(this.profiles);
            this.updateNavChip();
            return profile;
        },

        remove: function(id) {
            if (this.profiles.length <= 1) {
                var last = language() === 'ar' ? 'لا يمكن حذف الملف الأخير.' : 'The last profile cannot be deleted.';
                throw new Error(last);
            }
            var next = this.profiles.filter(function(profile) { return profile.id !== id; });
            if (next.length === this.profiles.length) return false;
            this.profiles = next;
            if (this.activeId === id) this.activeId = null;
            this.save(this.profiles);
            this.updateNavChip();
            return true;
        },

        choose: function(id, onSelected) {
            var profile = this.get(id);
            if (!profile) return false;
            this.activeId = profile.id;
            this.migrateProgress(profile.id);
            this.updateNavChip();
            var gate = document.getElementById('profile-gate');
            if (gate && gate.parentElement) gate.parentElement.removeChild(gate);
            if (typeof onSelected === 'function') onSelected(profile);
            return true;
        },

        /**
         * Startup gate and "Switch profile" sheet. Focus is locked to the tiles:
         * the tab bar is behind an opaque surface and must not receive the D-pad.
         */
        showGate: function(onSelected) {
            var self = this;
            var ar = language() === 'ar';
            var existing = document.getElementById('profile-gate');
            if (existing && existing.parentElement) existing.parentElement.removeChild(existing);

            var gate = document.createElement('div');
            gate.id = 'profile-gate';
            gate.className = 'profile-gate';
            gate.setAttribute('role', 'dialog');
            gate.setAttribute('aria-modal', 'true');
            gate.setAttribute('aria-label', ar ? 'اختيار الملف' : 'Choose a profile');

            var crest =
                '<svg class="profile-gate-crest" width="56" height="56" viewBox="0 0 48 48" fill="none" aria-hidden="true">' +
                '<path d="M24 4L44 14V34L24 44L4 34V14L24 4Z" stroke="#B3202F" stroke-width="2.5" fill="rgba(179,32,47,0.14)"/>' +
                '<path d="M16 15V33L32 15V33" stroke="#F5F6F8" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>' +
                '<circle cx="24" cy="24" r="3" fill="#D4AF6A"/>' +
                '</svg>';

            var html = '';
            html += '<div class="profile-gate-inner">';
            html += crest;
            html += '<div class="profile-gate-wordmark">NEXUSNIGHTS</div>';
            html += '<p class="profile-gate-kicker">' + (ar ? 'شاشة واحدة، ملفان' : 'One screen, two profiles') + '</p>';
            html += '<h1 class="profile-gate-title">' + (ar ? 'من يشاهد الآن؟' : 'Who’s watching?') + '</h1>';
            html += '<p class="profile-gate-sub">' + (ar ? 'لكل ملف سجل مشاهدة وقائمة خاصة على هذا الجهاز.' : 'Each profile keeps its own history and list on this TV.') + '</p>';
            html += '<div class="profile-gate-grid">';

            for (var i = 0; i < this.profiles.length; i++) {
                var profile = this.profiles[i];
                html += '<div class="profile-tile focusable" role="button" tabindex="0" data-profile-id="' + NexusConfig.escapeHtml(profile.id) + '">';
                html += '<span class="profile-avatar" style="background-image:' + this.avatarBackground(profile) + '">' + NexusConfig.escapeHtml(this.avatarInitial(profile)) + '</span>';
                html += '<span class="profile-name">' + NexusConfig.escapeHtml(profile.name) + '</span>';
                html += '</div>';
            }

            if (this.profiles.length < MAX_PROFILES) {
                html += '<div class="profile-tile profile-tile-add focusable" role="button" tabindex="0" data-add-profile="1">';
                html += '<span class="profile-avatar profile-avatar-add">' +
                    '<svg width="46" height="46" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>' +
                    '</span>';
                html += '<span class="profile-name">' + (ar ? 'أضف ملفًا' : 'Add profile') + '</span>';
                html += '</div>';
            }

            html += '</div>';
            html += '<p class="profile-gate-foot">' + (ar ? 'يمكنك التبديل أو إعادة التسمية من الإعدادات.' : 'Switch or rename profiles from Settings.') + '</p>';
            html += '</div>';

            gate.innerHTML = html;
            var app = document.getElementById('app') || document.body;
            app.appendChild(gate);

            var tiles = gate.querySelectorAll('.profile-tile');
            for (var t = 0; t < tiles.length; t++) {
                tiles[t].onclick = (function(element) {
                    return function() {
                        var add = element.getAttribute('data-add-profile');
                        if (add) {
                            self.promptCreate(onSelected);
                            return;
                        }
                        self.choose(element.getAttribute('data-profile-id'), onSelected);
                    };
                })(tiles[t]);
            }

            // Register tiles, then lock focus to the gate so the covered tab bar
            // cannot take the D-pad while the choice is open.
            FocusManager.clear();
            FocusManager.register(tiles);
            FocusManager.focusableElements = Array.prototype.slice.call(tiles);
            if (tiles.length) FocusManager.focus(tiles[0]);
        },

        promptCreate: function(onSelected) {
            var self = this;
            var ar = language() === 'ar';
            var entered = window.prompt(ar ? 'اسم الملف الجديد:' : 'New profile name:', '');
            if (!entered || !entered.replace(/\s+/g, ' ').trim()) return;
            try {
                var profile = this.create(entered);
                this.choose(profile.id, onSelected);
                if (window.NexusApp && NexusApp.showToast) {
                    NexusApp.showToast(ar ? 'أُنشئ الملف: ' + profile.name : 'Profile created: ' + profile.name);
                }
            } catch (error) {
                if (window.NexusApp && NexusApp.showToast) {
                    NexusApp.showToast(error.message);
                } else {
                    window.alert(error.message);
                }
                self.showGate(onSelected);
            }
        },

        switchProfile: function() {
            var self = this;
            this.showGate(function() {
                if (window.Navigator && Navigator.navigateTo) Navigator.navigateTo('home');
            });
        },

        updateNavChip: function() {
            var chip = document.getElementById('nav-profile');
            if (!chip) return;
            var profile = this.active();
            if (!profile) {
                chip.style.display = 'none';
                return;
            }
            chip.style.display = 'flex';
            var avatar = document.getElementById('nav-profile-avatar');
            var name = document.getElementById('nav-profile-name');
            if (avatar) {
                avatar.textContent = this.avatarInitial(profile);
                avatar.style.backgroundImage = this.avatarBackground(profile);
            }
            if (name) name.textContent = profile.name;
            chip.setAttribute('title', profile.name);
        }
    };

})(window);
