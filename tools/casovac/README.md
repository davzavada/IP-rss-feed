# Časovač denního sběru

Denní sběr (`.github/workflows/sber.yml`) nespouští plán GitHubu, ale časovač
na domácím serveru (kontejner `claude`, uživatel `claude`): každý den v 5:00
pražského času zavolá `gh workflow run sber.yml`. Plánované běhy GitHub
zdržoval o hodiny, ručně spuštěný běh startuje hned. Plán v `sber.yml` zůstává
jako záloha pro den, kdy časovač nevyjde.

Instalace (systemd uživatele, `gh` přihlášený k účtu s právem spouštět
workflow):

    cp owl-sber.service owl-sber.timer ~/.config/systemd/user/
    systemctl --user daemon-reload
    systemctl --user enable --now owl-sber.timer

Kontrola: `systemctl --user list-timers owl-sber.timer`, poslední pokus
`journalctl --user -u owl-sber.service -n 20`. Vypnutí:
`systemctl --user disable --now owl-sber.timer` (sběr pak dělá jen záloha,
se zpožděním GitHubu).
