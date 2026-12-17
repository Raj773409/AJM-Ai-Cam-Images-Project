# MySQL 8.4 for Render (private service). Render disks contain a lost+found folder, which MySQL refuses as a
# data directory, so the data lives in a subfolder of the mounted disk.
FROM mysql:8.4
CMD ["mysqld", "--datadir=/var/lib/mysql/data", "--innodb-buffer-pool-size=256M", "--max-connections=60"]
