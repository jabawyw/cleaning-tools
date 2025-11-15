const express = require('express');
const session = require('express-session');
const passport = require('passport');
const DiscordStrategy = require('passport-discord').Strategy;
const path = require('path');
const bodyParser = require('body-parser');
const cors = require('cors');
const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, PermissionsBitField } = require('discord.js');

class Dashboard {
    constructor(client, database) {
        this.client = client;
        this.db = database;
        this.app = express();
        this.port = process.env.DASHBOARD_PORT || 3000;
        
        this.setupMiddleware();
        this.setupAuth();
        this.setupRoutes();
    }

    setupMiddleware() {
        this.app.use(cors());
        this.app.use(bodyParser.json({ limit: '50mb' }));
        this.app.use(bodyParser.urlencoded({ extended: true, limit: '50mb' }));
        this.app.use(express.static(path.join(__dirname, 'public')));
        
        this.app.use(session({
            secret: process.env.SESSION_SECRET || 'your-secret-key',
            resave: false,
            saveUninitialized: false,
            cookie: { maxAge: 24 * 60 * 60 * 1000 }
        }));

        this.app.use(passport.initialize());
        this.app.use(passport.session());

        this.app.set('view engine', 'ejs');
        this.app.set('views', path.join(__dirname, 'views'));
    }

    setupAuth() {
        passport.use(new DiscordStrategy({
            clientID: process.env.DISCORD_CLIENT_ID,
            clientSecret: process.env.DISCORD_CLIENT_SECRET,
            callbackURL: process.env.DASHBOARD_URL + '/auth/discord/callback',
            scope: ['identify', 'guilds']
        }, (accessToken, refreshToken, profile, done) => {
            return done(null, profile);
        }));

        passport.serializeUser((user, done) => done(null, user));
        passport.deserializeUser((obj, done) => done(null, obj));
    }

    requireAuth = (req, res, next) => {
        if (req.isAuthenticated()) {
            return next();
        }
        res.redirect('/auth/discord');
    }

    setupRoutes() {
        // Auth routes
        this.app.get('/auth/discord', passport.authenticate('discord'));
        this.app.get('/auth/discord/callback', 
            passport.authenticate('discord', { failureRedirect: '/' }),
            (req, res) => res.redirect('/dashboard')
        );

        this.app.get('/logout', (req, res) => {
            req.logout(() => res.redirect('/'));
        });

        // Main routes
        this.app.get('/', (req, res) => {
            res.render('index', { user: req.user, client: this.client });
        });

        this.app.get('/dashboard', this.requireAuth, async (req, res) => {
            const userGuilds = req.user.guilds || [];
            const botGuilds = this.client.guilds.cache;
            
            const mutualGuilds = userGuilds.filter(guild => {
                const botGuild = botGuilds.get(guild.id);
                const hasPermissions = (parseInt(guild.permissions) & 0x8) === 0x8 || 
                                     (parseInt(guild.permissions) & 0x20) === 0x20;
                return botGuild && hasPermissions;
            });

            res.render('dashboard', { 
                user: req.user, 
                guilds: mutualGuilds,
                client: this.client 
            });
        });

        this.app.get('/guild/:guildId', this.requireAuth, async (req, res) => {
            const guildId = req.params.guildId;
            const guild = this.client.guilds.cache.get(guildId);
            
            if (!guild) {
                return res.status(404).render('error', { message: 'السيرفر غير موجود' });
            }

            const userGuild = req.user.guilds?.find(g => g.id === guildId);
            if (!userGuild) {
                return res.status(403).render('error', { message: 'ليس لديك صلاحية للوصول' });
            }

            const hasPermissions = (parseInt(userGuild.permissions) & 0x8) === 0x8 || 
                                 (parseInt(userGuild.permissions) & 0x20) === 0x20;
            if (!hasPermissions) {
                return res.status(403).render('error', { message: 'صلاحيات غير كافية' });
            }

            try {
                const settings = await this.db.getGuildSettings(guildId);
                const automodSettings = await this.db.getAutomodSettings(guildId);
                const tempVoiceSettings = await this.getTempVoiceSettings(guildId);
                const ticketPanels = await this.db.getTicketPanels(guildId);
                const stickyRoles = await this.db.getStickyRoles(guildId);

                const textChannels = guild.channels.cache.filter(c => c.type === 0).map(c => ({
                    id: c.id,
                    name: c.name,
                    position: c.position
                })).sort((a, b) => a.position - b.position);

                const voiceChannels = guild.channels.cache.filter(c => c.type === 2).map(c => ({
                    id: c.id,
                    name: c.name,
                    position: c.position
                })).sort((a, b) => a.position - b.position);

                const roles = guild.roles.cache.filter(r => r.id !== guild.id).map(r => ({
                    id: r.id,
                    name: r.name,
                    color: r.hexColor,
                    position: r.position
                })).sort((a, b) => b.position - a.position);

                const categories = guild.channels.cache.filter(c => c.type === 4).map(c => ({
                    id: c.id,
                    name: c.name,
                    position: c.position
                })).sort((a, b) => a.position - b.position);

                console.log('Categories found:', categories.length);

                res.render('guild', {
                    user: req.user,
                    guild: {
                        id: guild.id,
                        name: guild.name,
                        icon: guild.iconURL(),
                        memberCount: guild.memberCount
                    },
                    settings,
                    automodSettings,
                    tempVoiceSettings,
                    ticketPanels,
                    textChannels,
                    voiceChannels,
                    categories,
                    roles,
                    stickyRoles
                });
            } catch (error) {
                console.error('Error loading guild data:', error);
                res.status(500).render('error', { message: 'خطأ في تحميل بيانات السيرفر' });
            }
        });

        // API Routes
        this.app.post('/api/guild/:guildId/send-interface', this.requireAuth, async (req, res) => {
            try {
                const guildId = req.params.guildId;
                const { type, channelId } = req.body;
                
                const guild = this.client.guilds.cache.get(guildId);
                if (!guild) {
                    return res.status(404).json({ success: false, message: 'Guild not found' });
                }
                
                const channel = guild.channels.cache.get(channelId);
                if (!channel) {
                    return res.status(404).json({ success: false, message: 'Channel not found' });
                }

                const me = guild.members.me || await guild.members.fetch(this.client.user.id);
                const perms = channel.permissionsFor(me);
                if (!perms?.has(PermissionsBitField.Flags.SendMessages)) {
                    return res.status(403).json({ success: false, message: 'البوت لا يملك صلاحية إرسال الرسائل في هذه القناة' });
                }
                if (!perms?.has(PermissionsBitField.Flags.EmbedLinks)) {
                    return res.status(403).json({ success: false, message: 'البوت يحتاج صلاحية Embed Links في هذه القناة' });
                }
                
                let embed, components;
                
                switch (type) {
                    case 'tempvoice': {
                        const { creatorChannel } = await this.setupTempVoiceSystem(guild);
                        const updatePayload = {
                            enabled: true,
                            interface_channel: channelId
                        };
                        if (creatorChannel?.id) {
                            updatePayload.creator_channels = [creatorChannel.id];
                        }
                        await this.updateTempVoiceSettings(guildId, updatePayload);

                        ({ embed, components } = this.createTempVoiceInterface());
                        break;
                    }
                    case 'logging':
                        ({ embed, components } = this.createLoggingInterface());
                        break;
                    default:
                        ({ embed, components } = this.createGeneralInterface());
                }
                
                const message = await channel.send({ embeds: [embed], components });
                
                const successMessage = 'تم إرسال رسالة التحكم بنجاح';
                
                res.json({
                    success: true,
                    message: successMessage,
                    messageId: message.id
                });

            } catch (error) {
                console.error('Error sending interface:', error);
                res.status(500).json({ success: false, message: 'خطأ في إرسال الواجهة' });
            }
        });

        this.app.post('/api/guild/:guildId/send-message', this.requireAuth, async (req, res) => {
            try {
                const guildId = req.params.guildId;
                const { channelId, content, embedData } = req.body;
                
                const guild = this.client.guilds.cache.get(guildId);
                if (!guild) {
                    return res.status(404).json({ success: false, message: 'السيرفر غير موجود' });
                }

                const channel = guild.channels.cache.get(channelId);
                if (!channel || channel.type !== 0) {
                    return res.status(404).json({ success: false, message: 'القناة النصية غير موجودة' });
                }

                const messageOptions = {};
                
                if (content && content.trim()) {
                    messageOptions.content = content;
                }

                if (embedData && embedData.title) {
                    const embed = new EmbedBuilder()
                        .setTitle(embedData.title)
                        .setColor(embedData.color || '#0099ff');
                    
                    if (embedData.description) embed.setDescription(embedData.description);
                    if (embedData.thumbnail) embed.setThumbnail(embedData.thumbnail);
                    if (embedData.image) embed.setImage(embedData.image);
                    if (embedData.footer) embed.setFooter({ text: embedData.footer });
                    if (embedData.timestamp) embed.setTimestamp();

                    messageOptions.embeds = [embed];
                }

                if (!messageOptions.content && !messageOptions.embeds) {
                    return res.status(400).json({ success: false, message: 'يجب إدخال محتوى أو embed' });
                }

                const message = await channel.send(messageOptions);
                
                res.json({ 
                    success: true, 
                    message: 'تم إرسال الرسالة بنجاح',
                    messageId: message.id
                });

            } catch (error) {
                console.error('Error sending message:', error);
                res.status(500).json({ success: false, message: 'خطأ في إرسال الرسالة' });
            }
        });

        this.app.post('/api/guild/:guildId/tempvoice', this.requireAuth, async (req, res) => {
            try {
                const guildId = req.params.guildId;
                const settings = req.body;
                
                // Handle creator_channels array
                if (settings.creator_channel) {
                    settings.creator_channels = [settings.creator_channel];
                    delete settings.creator_channel;
                }
                
                await this.updateTempVoiceSettings(guildId, settings);
                res.json({ success: true, message: 'تم حفظ إعدادات القنوات المؤقتة بنجاح' });
            } catch (error) {
                console.error('Error updating tempvoice settings:', error);
                res.status(500).json({ success: false, message: 'خطأ في حفظ الإعدادات' });
            }
        });

        this.app.post('/api/guild/:guildId/automod', this.requireAuth, async (req, res) => {
            try {
                const guildId = req.params.guildId;
                const incoming = req.body;

                const currentSettings = await this.db.getAutomodSettings(guildId);
                const updatedSettings = { ...currentSettings, ...incoming };

                await this.db.updateAutomodSettings(guildId, updatedSettings);
                res.json({ success: true, message: 'تم تحديث إعدادات التعديل التلقائي بنجاح' });
            } catch (error) {
                console.error('Error updating automod settings:', error);
                res.status(500).json({ success: false, message: 'خطأ في تحديث إعدادات التعديل التلقائي' });
            }
        });

        this.app.post('/api/guild/:guildId/logging-settings', this.requireAuth, async (req, res) => {
            try {
                const guildId = req.params.guildId;
                const incoming = req.body;

                const currentSettings = await this.db.getGuildSettings(guildId);
                const updatedSettings = {
                    ...currentSettings,
                    logging_enabled: Boolean(incoming.logging_enabled),
                    log_channel: incoming.log_channel || null
                };

                await this.db.updateGuildSettings(guildId, updatedSettings);
                res.json({ success: true, message: 'تم تحديث إعدادات السجلات بنجاح' });
            } catch (error) {
                console.error('Error updating logging settings:', error);
                res.status(500).json({ success: false, message: 'خطأ في تحديث إعدادات السجلات' });
            }
        });

        this.app.post('/api/guild/:guildId/leveling', this.requireAuth, async (req, res) => {
            try {
                const guildId = req.params.guildId;
                const incoming = req.body || {};

                const currentSettings = await this.db.getGuildSettings(guildId);
                const normalizeBool = (value) => value === true || value === 'true' || value === 'on' || value === '1' || value === 1;

                const updatedSettings = {
                    ...currentSettings,
                    leveling_enabled: normalizeBool(incoming.leveling_enabled),
                    leveling_channel: incoming.leveling_channel || null
                };

                await this.db.updateGuildSettings(guildId, updatedSettings);
                res.json({ success: true, message: 'تم تحديث إعدادات المستويات بنجاح' });
            } catch (error) {
                console.error('Error updating leveling settings:', error);
                res.status(500).json({ success: false, message: 'خطأ في تحديث إعدادات المستويات' });
            }
        });

        this.app.post('/api/guild/:guildId/autorole', this.requireAuth, async (req, res) => {
            try {
                const guildId = req.params.guildId;
                const incoming = req.body || {};

                const currentSettings = await this.db.getGuildSettings(guildId);
                const normalizeBool = (value) => value === true || value === 'true' || value === 'on' || value === '1' || value === 1;

                const updatedSettings = {
                    ...currentSettings,
                    autorole_enabled: normalizeBool(incoming.autorole_enabled),
                    autorole_role: incoming.autorole_role || null
                };

                await this.db.updateGuildSettings(guildId, updatedSettings);
                res.json({ success: true, message: 'تم تحديث إعدادات الرتبة التلقائية' });
            } catch (error) {
                console.error('Error updating autorole settings:', error);
                res.status(500).json({ success: false, message: 'خطأ في تحديث إعدادات الرتبة التلقائية' });
            }
        });

        this.app.get('/api/guild/:guildId/sticky-roles', this.requireAuth, async (req, res) => {
            try {
                const guildId = req.params.guildId;
                const [settings, stickyRoles] = await Promise.all([
                    this.db.getGuildSettings(guildId),
                    this.db.getStickyRoles(guildId)
                ]);
                res.json({
                    success: true,
                    stickyRoles,
                    enabled: Boolean(settings?.sticky_roles_enabled)
                });
            } catch (error) {
                console.error('Error fetching sticky roles:', error);
                res.status(500).json({ success: false, message: 'خطأ في جلب بيانات Sticky Roles' });
            }
        });

        this.app.post('/api/guild/:guildId/sticky-roles/settings', this.requireAuth, async (req, res) => {
            try {
                const guildId = req.params.guildId;
                const incoming = req.body || {};
                const normalizeBool = (value) => value === true || value === 'true' || value === 'on' || value === '1' || value === 1;
                const settings = await this.db.getGuildSettings(guildId);
                settings.sticky_roles_enabled = normalizeBool(incoming.sticky_roles_enabled);
                await this.db.updateGuildSettings(guildId, settings);
                res.json({ success: true, enabled: settings.sticky_roles_enabled });
            } catch (error) {
                console.error('Error updating sticky roles setting:', error);
                res.status(500).json({ success: false, message: 'خطأ في تحديث حالة Sticky Roles' });
            }
        });

        this.app.post('/api/guild/:guildId/sticky-roles', this.requireAuth, async (req, res) => {
            try {
                const guildId = req.params.guildId;
                const { user_id: userId } = req.body || {};

                if (!userId || !/^\d{17,20}$/.test(userId)) {
                    return res.status(400).json({ success: false, message: 'معرّف العضو غير صالح' });
                }

                const guild = this.client.guilds.cache.get(guildId);
                if (!guild) {
                    return res.status(404).json({ success: false, message: 'السيرفر غير موجود' });
                }

                const member = await guild.members.fetch(userId).catch(() => null);
                if (!member) {
                    return res.status(404).json({ success: false, message: 'العضو غير موجود في السيرفر حالياً' });
                }

                const botMember = guild.members.me || await guild.members.fetch(this.client.user.id);
                if (!botMember) {
                    return res.status(500).json({ success: false, message: 'تعذر التحقق من صلاحيات البوت' });
                }

                const manageableRoles = member.roles.cache
                    .filter(role => role.id !== guildId) // exclude @everyone
                    .filter(role => !role.managed)
                    .filter(role => botMember.roles.highest.comparePositionTo(role) > 0);

                const roleIds = Array.from(new Set(manageableRoles.map(role => role.id)));

                await this.db.setStickyRoles(guildId, userId, roleIds);
                const stickyRoles = await this.db.getStickyRoles(guildId);
                res.json({ success: true, stickyRoles, savedRoles: roleIds.length });
            } catch (error) {
                console.error('Error saving sticky role:', error);
                res.status(500).json({ success: false, message: 'خطأ في حفظ بيانات Sticky Roles' });
            }
        });

        this.app.delete('/api/guild/:guildId/sticky-roles/:userId', this.requireAuth, async (req, res) => {
            try {
                const guildId = req.params.guildId;
                const { userId } = req.params;

                if (!userId || !/^\d{17,20}$/.test(userId)) {
                    return res.status(400).json({ success: false, message: 'مُعرف الحذف غير صالح' });
                }

                await this.db.deleteStickyRoles(guildId, userId);
                const stickyRoles = await this.db.getStickyRoles(guildId);
                res.json({ success: true, stickyRoles });
            } catch (error) {
                console.error('Error deleting sticky role:', error);
                res.status(500).json({ success: false, message: 'خطأ في حذف بيانات Sticky Roles' });
            }
        });

        this.app.post('/api/guild/:guildId/settings', this.requireAuth, async (req, res) => {
            try {
                const guildId = req.params.guildId;
                const incoming = req.body;
                const currentSettings = await this.db.getGuildSettings(guildId);
                const updatedSettings = {
                    ...currentSettings,
                    ...incoming
                };
                
                await this.db.updateGuildSettings(guildId, updatedSettings);
                res.json({ success: true, message: 'تم تحديث الإعدادات بنجاح' });
            } catch (error) {
                console.error('Error updating settings:', error);
                res.status(500).json({ success: false, message: 'خطأ في تحديث الإعدادات' });
            }
        });

        this.app.post('/api/guild/:guildId/tickets/panel', this.requireAuth, async (req, res) => {
            try {
                const guildId = req.params.guildId;
                const incoming = req.body || {};

                if (!incoming.name) {
                    return res.status(400).json({ success: false, message: 'يرجى تحديد اسم اللوحة' });
                }

                const ensureArray = (value) => {
                    if (!value) return [];
                    if (Array.isArray(value)) return value.filter(Boolean);
                    if (typeof value === 'string') return value.split(',').map(v => v.trim()).filter(Boolean);
                    return [];
                };

                const toNumber = (value, fallback = 0) => {
                    const num = parseInt(value, 10);
                    return Number.isFinite(num) ? num : fallback;
                };

                const toBool = (value) => value === true || value === 'true' || value === 'on' || value === 1;

                const normalizeButtons = (buttonsInput) => {
                    if (!buttonsInput) return [];
                    let arr = buttonsInput;
                    if (typeof arr === 'string') {
                        try {
                            arr = JSON.parse(arr);
                        } catch (err) {
                            console.warn('Failed to parse buttons JSON:', err);
                            return [];
                        }
                    }
                    if (!Array.isArray(arr)) return [];
                    const allowedStyles = ['primary', 'success', 'danger', 'secondary'];
                    const now = Date.now();
                    return arr
                        .map((btn, index) => {
                            const label = (btn?.label || '').toString().trim().slice(0, 80);
                            if (!label) return null;
                            const style = allowedStyles.includes(btn?.style) ? btn.style : 'primary';
                            const emoji = (btn?.emoji || '').toString().trim() || null;
                            const categoryId = (btn?.category_id || '').toString().trim() || null;
                            return {
                                id: (btn?.id || `btn_${now}_${index}`),
                                label,
                                style,
                                emoji,
                                category_id: categoryId
                            };
                        })
                        .filter(Boolean);
                };

                const panelData = {
                    name: incoming.name.trim(),
                    emoji: incoming.emoji?.trim() || null,
                    description: incoming.description || '',
                    button_label: incoming.button_label?.trim() || 'فتح تذكرة',
                    button_style: incoming.button_style || 'primary',
                    panel_channel: incoming.panel_channel || null,
                    category_id: incoming.category_id || null,
                    support_role: incoming.support_role || null,
                    admin_roles: ensureArray(incoming.admin_roles),
                    ticket_limit: Math.max(1, toNumber(incoming.ticket_limit, 1)),
                    welcome_message: incoming.welcome_message || '',
                    claim_enabled: toBool(incoming.claim_enabled),
                    claim_rename_pattern: incoming.claim_rename_pattern?.trim() || 'ticket-{number}-claimed-by-{claim}',
                    transcript_enabled: toBool(incoming.transcript_enabled),
                    transcript_channel: incoming.transcript_channel || null,
                    auto_close_hours: Math.max(0, toNumber(incoming.auto_close_hours, 0)),
                    auto_delete_hours: Math.max(0, toNumber(incoming.auto_delete_hours, 0)),
                    lock_on_close: toBool(incoming.lock_on_close),
                    reopen_enabled: toBool(incoming.reopen_enabled)
                };

                const normalizedButtons = normalizeButtons(incoming.buttons);
                if (!normalizedButtons.length) {
                    return res.status(400).json({ success: false, message: 'أضف زرًا واحدًا على الأقل للوحة التذاكر' });
                }
                if (normalizedButtons.some(btn => !btn.category_id)) {
                    return res.status(400).json({ success: false, message: 'يرجى اختيار فئة لكل زر في اللوحة' });
                }
                panelData.buttons = normalizedButtons;

                if (!panelData.claim_enabled) {
                    panelData.claim_rename_pattern = null;
                }
                if (!panelData.transcript_enabled) {
                    panelData.transcript_channel = null;
                }

                const panelId = await this.db.saveTicketPanel(guildId, incoming.panelId, panelData);
                const panel = { id: panelId, ...panelData };
                res.json({ success: true, panelId, panel });
            } catch (error) {
                console.error('Error saving ticket panel:', error);
                res.status(500).json({ success: false, message: 'خطأ في حفظ لوحة التذاكر' });
            }
        });

        this.app.delete('/api/guild/:guildId/tickets/panel/:panelId', this.requireAuth, async (req, res) => {
            try {
                const guildId = req.params.guildId;
                const panelId = req.params.panelId;
                if (!panelId) {
                    return res.status(400).json({ success: false, message: 'معرّف اللوحة غير صالح' });
                }

                await this.db.deleteTicketPanel(guildId, panelId);
              
                res.json({ success: true });
            } catch (error) {
                console.error('Error deleting ticket panel:', error);
                res.status(500).json({ success: false, message: 'خطأ في حذف لوحة التذاكر' });
            }
        });

        this.app.get('/api/guild/:guildId/tickets/panels', this.requireAuth, async (req, res) => {
            try {
                const guildId = req.params.guildId;
                const panels = await this.db.getTicketPanels(guildId);
                res.json({ success: true, panels });
            } catch (error) {
                console.error('Error fetching ticket panels:', error);
                res.status(500).json({ success: false, message: 'خطأ في جلب لوحات التذاكر' });
            }
        });

        this.app.post('/api/guild/:guildId/tickets/panel/:panelId/send', this.requireAuth, async (req, res) => {
            try {
                const guildId = req.params.guildId;
                const panelId = req.params.panelId;
                const { channelId } = req.body || {};

                const guild = this.client.guilds.cache.get(guildId);
                if (!guild) {
                    return res.status(404).json({ success: false, message: 'السيرفر غير موجود' });
                }

                const panels = await this.db.getTicketPanels(guildId);
                const panel = panels.find(p => p.id === panelId);
                if (!panel) {
                    return res.status(404).json({ success: false, message: 'اللوحة غير موجودة' });
                }

                const targetChannelId = channelId || panel.panel_channel;
                if (!targetChannelId) {
                    return res.status(400).json({ success: false, message: 'يرجى اختيار القناة التي سترسل إليها اللوحة' });
                }

                const channel = guild.channels.cache.get(targetChannelId);
                if (!channel || channel.type !== 0) {
                    return res.status(400).json({ success: false, message: 'القناة المحددة غير صالحة أو ليست نصية' });
                }

                const styleMap = {
                    primary: ButtonStyle.Primary,
                    success: ButtonStyle.Success,
                    danger: ButtonStyle.Danger,
                    secondary: ButtonStyle.Secondary
                };

                const panelButtons = Array.isArray(panel.buttons) && panel.buttons.length
                    ? panel.buttons
                    : [{
                        id: `${panel.id}-btn`,
                        label: panel.button_label || 'فتح تذكرة',
                        style: panel.button_style || 'primary',
                        emoji: panel.emoji || null,
                        category_id: null
                    }];

                const buttonRows = [];
                for (let i = 0; i < panelButtons.length; i += 5) {
                    const row = new ActionRowBuilder();
                    panelButtons.slice(i, i + 5).forEach((btn, idx) => {
                        const builder = new ButtonBuilder()
                            .setCustomId(`ticket_create:${panel.id}:${btn.id || `${i}_${idx}`}`)
                            .setLabel((btn.label || 'فتح تذكرة').toString().slice(0, 80))
                            .setStyle(styleMap[btn.style] || ButtonStyle.Primary);
                        if (btn.emoji) {
                            builder.setEmoji(btn.emoji);
                        }
                        row.addComponents(builder);
                    });
                    buttonRows.push(row);
                }

                const embed = new EmbedBuilder()
                    .setColor('#4c1d95')
                    .setTitle(panel.name || 'التذاكر')
                    .setDescription(panel.description || 'اضغط على الزر أدناه لفتح تذكرة جديدة')
                    .setFooter({ text: guild.name || 'Ticket Panel' })
                    .setTimestamp();

                await channel.send({
                    embeds: [embed],
                    components: buttonRows
                });

                res.json({ success: true, message: 'تم إرسال اللوحة بنجاح' });
            } catch (error) {
                console.error('Error sending ticket panel:', error);
                res.status(500).json({ success: false, message: 'خطأ في إرسال اللوحة' });
            }
        });
    }

    createTempVoiceInterface() {
        const embed = new EmbedBuilder()
            .setColor('#00ff88')
            .setTitle('🎤 TempVoice Interface')
            .setDescription(`
يمكنك التحكم في القناة الصوتية المؤقتة من خلال هذه الخيارات:

**الأزرار المتاحة:**
✏️ **تغيير اسم** - تخصيص اسم القناة
👥 **حد عدد الأعضاء** - تحديد عدد الأعضاء المسموح
🛡️ **منح الثقة** - السماح لعضو بالدخول حتى لو كانت القناة مقفلة/مخفية
🚫 **إزالة الثقة** - إعادة العضو للوضع الطبيعي
👑 **نقل الملكية** - تمرير التحكم لعضو آخر عبر قائمة منسدلة
📵 **طرد العضو** - اختيار عضو لطرده من القناة
🗑️ **حذف القناة** - إنهاء الجلسة

يمكن استخدام هذه الأزرار فقط من خلال مالك القناة أو الأعضاء الذين لديهم صلاحية
            `)
            .setFooter({ text: 'استخدم الأزرار أدناه للتحكم في قناتك المؤقتة' })
            .setTimestamp();

        const row1 = new ActionRowBuilder()
            .addComponents(
                new ButtonBuilder()
                    .setCustomId('tempvoice_rename')
                    .setLabel('تغيير اسم')
                    .setEmoji('🔧')
                    .setStyle(ButtonStyle.Primary),
                new ButtonBuilder()
                    .setCustomId('tempvoice_limit')
                    .setLabel('حد عدد الأعضاء')
                    .setEmoji('👥')
                    .setStyle(ButtonStyle.Primary),
                new ButtonBuilder()
                    .setCustomId('tempvoice_trust')
                    .setLabel('منح الثقة')
                    .setEmoji('🛡️')
                    .setStyle(ButtonStyle.Success)
            );

        const row2 = new ActionRowBuilder()
            .addComponents(
                new ButtonBuilder()
                    .setCustomId('tempvoice_distrust')
                    .setLabel('إزالة الثقة')
                    .setEmoji('🚫')
                    .setStyle(ButtonStyle.Secondary),
                new ButtonBuilder()
                    .setCustomId('tempvoice_transfer')
                    .setLabel('نقل الملكية')
                    .setEmoji('👑')
                    .setStyle(ButtonStyle.Primary),
                new ButtonBuilder()
                    .setCustomId('tempvoice_delete')
                    .setLabel('حذف القناة')
                    .setEmoji('🗑️')
                    .setStyle(ButtonStyle.Danger)
            );

        const row3 = new ActionRowBuilder()
            .addComponents(
                new StringSelectMenuBuilder()
                    .setCustomId('tempvoice_visibility')
                    .setPlaceholder('إدارة ظهور القناة...')
                    .addOptions([
                        {
                            label: 'قفل',
                            value: 'lock',
                            emoji: '🔒'
                        },
                        {
                            label: 'إخفاء',
                            value: 'hide',
                            emoji: '🙈'
                        },
                        {
                            label: 'فتح',
                            value: 'open',
                            emoji: '✅'
                        }
                    ])
            );

        return { embed, components: [row1, row2, row3] };
    }

    createLoggingInterface() {
        const embed = new EmbedBuilder()
            .setColor('#ffaa00')
            .setTitle('📋 نظام السجلات')
            .setDescription(`
**ابق على اطلاع بكل الأحداث في سيرفرك**

سيقوم البوت بإرسال رسائل تلقائية لكل من الأحداث التالية:

👢 الطرد | ⛔️ الحظر | 🔇 التايم أوت
🗑️ حذف الرسائل | ✏️ تعديل الرسائل
🔊 الطرد من الفويس | 🎙️ الدخول والخروج من القنوات الصوتية
🗂️ إنشاء/حذف القنوات والأدوار

يمكنك التحكم بالقناة التي تظهر فيها هذه السجلات من لوحة التحكم.
            `)
            .setFooter({ text: 'اضبط القناة من لوحة التحكم > نظام السجلات' })
            .setTimestamp();

        return { embed, components: [] };
    }

    createGeneralInterface() {
        const embed = new EmbedBuilder()
            .setColor('#0099ff')
            .setTitle('🎮 General Interface')
            .setDescription(`
**الواجهة العامة**

أدوات ومعلومات مفيدة للجميع:

📊 **مستواي** - عرض مستواك ونقاط الخبرة
🏆 **المتصدرين** - قائمة أعلى الأعضاء
🎲 **العاب** - ألعاب تفاعلية ممتعة
💰 **الاقتصاد** - نظام العملات والمتجر
🎁 **المكافآت اليومية** - احصل على مكافأتك
ℹ️ **معلومات البوت** - تفاصيل عن البوت

استمتع باستخدام هذه الأدوات المفيدة!
            `)
            .setFooter({ text: 'متاح لجميع الأعضاء' })
            .setTimestamp();

        const row1 = new ActionRowBuilder()
            .addComponents(
                new ButtonBuilder()
                    .setCustomId('general_my_level')
                    .setLabel('مستواي')
                    .setEmoji('📊')
                    .setStyle(ButtonStyle.Primary),
                new ButtonBuilder()
                    .setCustomId('general_leaderboard')
                    .setLabel('المتصدرين')
                    .setEmoji('🏆')
                    .setStyle(ButtonStyle.Primary),
                new ButtonBuilder()
                    .setCustomId('general_games')
                    .setLabel('العاب')
                    .setEmoji('🎲')
                    .setStyle(ButtonStyle.Success)
            );

        const row2 = new ActionRowBuilder()
            .addComponents(
                new ButtonBuilder()
                    .setCustomId('general_economy')
                    .setLabel('الاقتصاد')
                    .setEmoji('💰')
                    .setStyle(ButtonStyle.Success),
                new ButtonBuilder()
                    .setCustomId('general_daily')
                    .setLabel('المكافآت اليومية')
                    .setEmoji('🎁')
                    .setStyle(ButtonStyle.Success),
                new ButtonBuilder()
                    .setCustomId('general_bot_info')
                    .setLabel('معلومات البوت')
                    .setEmoji('ℹ️')
                    .setStyle(ButtonStyle.Secondary)
            );

        return { embed, components: [row1, row2] };
    }

    async getTempVoiceSettings(guildId) {
        try {
            const data = await this.db.getData('temp_voice_settings', guildId, null, 'config');
            if (data.length === 0) {
                const defaultSettings = {
                    enabled: false,
                    creator_channels: [],
                    interface_channel: null,
                    channel_name_format: '🎤 قناة {user}',
                    default_user_limit: 0
                };
                await this.db.setData('temp_voice_settings', guildId, null, null, null, 'config', JSON.stringify(defaultSettings));
                return defaultSettings;
            }
            return JSON.parse(data[0].data_value);
        } catch (error) {
            console.error('Error getting temp voice settings:', error);
            return {
                enabled: false,
                creator_channels: [],
                interface_channel: null,
                category_id: null,
                channel_name_format: '🎤 قناة {user}',
                default_user_limit: 0
            };
        }
    }

    async setupTempVoiceSystem(guild) {
        const { ChannelType } = require('discord.js');
        
        try {
            console.log(`Setting up TempVoice system for guild: ${guild.name}`);

            let creatorChannel = guild.channels.cache.find(
                c => c.name === '➕〢انشاء・صوت' && c.type === ChannelType.GuildVoice
            );

            if (!creatorChannel) {
                console.log('Creating TempVoice creator channel...');
                creatorChannel = await guild.channels.create({
                    name: '➕〢انشاء・صوت',
                    type: ChannelType.GuildVoice,
                    reason: 'TempVoice creator channel auto-setup'
                });
                console.log(`Creator channel created: ${creatorChannel.name}`);
            } else {
                console.log('TempVoice creator channel already exists');
            }

            const currentSettings = await this.getTempVoiceSettings(guild.id);
            const creatorSet = new Set(currentSettings.creator_channels || []);
            if (creatorChannel) {
                creatorSet.add(creatorChannel.id);
            }

            await this.updateTempVoiceSettings(guild.id, {
                enabled: true,
                creator_channels: Array.from(creatorSet)
            });

            console.log(`TempVoice system auto-setup completed for guild ${guild.name}`);
            
            return { creatorChannel };

        } catch (error) {
            console.error('Error setting up TempVoice system:', error);
            throw error;
        }
    }

    async updateTempVoiceSettings(guildId, settings) {
        // Get current settings first
        const currentSettings = await this.getTempVoiceSettings(guildId);
        
        // Merge with new settings
        const updatedSettings = { ...currentSettings, ...settings };
        
        await this.db.setData('temp_voice_settings', guildId, null, null, null, 'config', JSON.stringify(updatedSettings));
    }

    start() {
        this.app.listen(this.port, () => {
            console.log(`🌐 Dashboard running on http://localhost:${this.port}`);
        });
    }
}

module.exports = Dashboard;
