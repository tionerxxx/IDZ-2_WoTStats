const express = require('express');
const axios = require('axios');
const cors = require('cors');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const APP_ID = '284db22070f7c4341ce46ab27f0dbb23'; 
const BASE_URL = 'https://api.worldoftanks.eu';

app.use(cors());
app.use(express.json());

//Раздача статического интерфейса
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

//Главный эндпоинт для получения статистики
app.get('/api/stats/:nickname', async (req, res) => {
    try {
        const { nickname } = req.params;

        if (!nickname || nickname.trim().length < 3) {
            return res.status(400).json({ error: 'Никнейм должен содержать минимум 3 символа.' });
        }

        const cleanNickname = nickname.trim();
        console.log(`\n[Запрос] Поиск игрока: "${cleanNickname}"...`);

        //Поиск account_id по никнейму
        const searchUrl = `${BASE_URL}/wot/account/list/`;
        const searchResponse = await axios.get(searchUrl, {
            params: {
                application_id: APP_ID,
                search: cleanNickname,
                type: 'startswith'
            }
        });

        if (searchResponse.data.status !== 'ok') {
            console.error('Ошибка Wargaming API на Шаге 1:', searchResponse.data.error);
            return res.status(500).json({ 
                error: `Ошибка WG API: ${searchResponse.data.error?.message || 'Неизвестная ошибка поиска.'}` 
            });
        }

        const searchData = searchResponse.data.data;
        const exactMatch = searchData.find(
            player => player.nickname.toLowerCase() === cleanNickname.toLowerCase()
        );

        if (!searchData || searchData.length === 0 || !exactMatch) {
            console.warn(`[Предупреждение] Игрок "${cleanNickname}" не найден.`);
            return res.status(404).json({ error: `Игрок "${cleanNickname}" не найден на EU сервере.` });
        }

        const accountId = exactMatch.account_id;
        const exactNickname = exactMatch.nickname;
        console.log(`[Успех] Найден ID: ${accountId} для игрока ${exactNickname}`);

        //Запрос подробной публичной статистики аккаунта
        const infoUrl = `${BASE_URL}/wot/account/info/`;
        const infoResponse = await axios.get(infoUrl, {
            params: {
                application_id: APP_ID,
                account_id: accountId,
                fields: 'global_rating,clan_id,client_language,logout_at,created_at,statistics.all.battles,statistics.all.wins,statistics.all.losses,statistics.all.draws,statistics.all.spotted,statistics.all.hits_percents,statistics.all.frags'
            }
        });

        if (infoResponse.data.status !== 'ok' || !infoResponse.data.data[accountId]) {
            console.error('Ошибка Wargaming API на Шаге 2:', infoResponse.data.error);
            return res.status(500).json({ error: 'Не удалось получить детальную статистику аккаунта.' });
        }

        const playerData = infoResponse.data.data[accountId];

        if (playerData.statistics === null) {
            return res.status(403).json({ error: 'Этот аккаунт является приватным (скрыт пользователем).' });
        }

        const statsAll = playerData.statistics.all;
        const battles = statsAll.battles;
        const wins = statsAll.wins;
        
        const winRate = battles > 0 ? ((wins / battles) * 100).toFixed(2) : '0.00';
        const avgFrags = battles > 0 ? (statsAll.frags / battles).toFixed(2) : '0.00';

        //Получение информации о клане
        let clanData = null;
        if (playerData.clan_id) {
            try {
                const clanUrl = `${BASE_URL}/wot/clans/info/`;
                const clanResponse = await axios.get(clanUrl, {
                    params: {
                        application_id: APP_ID,
                        clan_id: playerData.clan_id,
                        fields: 'name,tag,emblems.x64.portal'
                    }
                });
                if (clanResponse.data.status === 'ok' && clanResponse.data.data[playerData.clan_id]) {
                    clanData = clanResponse.data.data[playerData.clan_id];
                }
            } catch (clanErr) {
                console.error('Ошибка при получении данных клана:', clanErr.message);
            }
        }

        //Топ-3 техники по количеству боёв + Энциклопедия
        let topTanks = [];
        try {
            const tanksUrl = `${BASE_URL}/wot/account/tanks/`;
            const tanksResponse = await axios.get(tanksUrl, {
                params: {
                    application_id: APP_ID,
                    account_id: accountId,
                    fields: 'tank_id,statistics.battles,statistics.wins'
                }
            });

            if (tanksResponse.data.status === 'ok' && tanksResponse.data.data[accountId]) {
                const rawTanks = tanksResponse.data.data[accountId];
                
                const sortedTanks = rawTanks
                    .sort((a, b) => b.statistics.battles - a.statistics.battles)
                    .slice(0, 3);
                
                const tankIds = sortedTanks.map(t => t.tank_id).join(',');

                const encUrl = `${BASE_URL}/wot/encyclopedia/vehicles/`;
                const encResponse = await axios.get(encUrl, {
                    params: {
                        application_id: APP_ID,
                        tank_id: tankIds,
                        fields: 'name,images.small_icon'
                    }
                });

                const encData = encResponse.data.status === 'ok' ? encResponse.data.data : {};
                
                topTanks = sortedTanks.map(t => {
                    const tankInfo = encData[t.tank_id];
                    return {
                        tank_id: t.tank_id,
                        name: tankInfo ? tankInfo.name : `Неизвестный танк (ID: ${t.tank_id})`,
                        icon: tankInfo ? tankInfo.images.small_icon : null,
                        battles: t.statistics.battles,
                        win_rate: t.statistics.battles > 0 ? ((t.statistics.wins / t.statistics.battles) * 100).toFixed(1) : '0'
                    };
                });
            }
        } catch (tanksErr) {
            console.error('Ошибка при получении танков и их названий:', tanksErr.message);
        }

        return res.json({
            account_info: {
                account_id: accountId,
                nickname: exactNickname,
                global_rating: playerData.global_rating,
                client_language: playerData.client_language ? playerData.client_language.toUpperCase() : 'Unknown',
                created_at: new Date(playerData.created_at * 1000).toLocaleDateString('uk-UA'),
                last_battle: new Date(playerData.logout_at * 1000).toLocaleDateString('uk-UA')
            },
            statistics: {
                battles: battles,
                wins: wins,
                losses: statsAll.losses,
                draws: statsAll.draws,
                win_rate: `${winRate}%`,
                hits_percent: `${statsAll.hits_percents}%`,
                avg_frags: avgFrags,
                spotted: statsAll.spotted
            },
            clan: clanData ? {
                name: clanData.name,
                tag: clanData.tag,
                emblem: clanData.emblems.x64.portal
            } : null,
            top_tanks: topTanks
        });

    } catch (error) {
        console.error('Критическая ошибка сервера:', error.message);
        return res.status(500).json({ error: 'Внутренняя ошибка сервера при обработке запроса.' });
    }
});

app.listen(PORT, () => {
    console.log(`=======================================================`);
    console.log(` Сервер ИДЗ успешно запущен!`);
    console.log(` Веб-интерфейс доступен тут: http://localhost:${PORT}`);
    console.log(`=======================================================`);
});