package edu.collegedeploy.sample;

import java.util.Map;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@SpringBootApplication
@RestController
public class SampleApplication {
    private final JdbcTemplate database;

    public SampleApplication(JdbcTemplate database) {
        this.database = database;
    }

    public static void main(String[] args) {
        SpringApplication.run(SampleApplication.class, args);
    }

    @GetMapping("/")
    public Map<String, String> home() {
        database.queryForObject("SELECT 1", Integer.class);
        return Map.of("service", "CollegeDeploy Spring Boot sample", "database", "connected");
    }
}
